import { warn } from "../../dae.js";
import { getEffectItem, getEffectSource } from "./effectSource.js";
import { checkScript, notifyRefused } from "./scriptApproval.js";
import { requestApproval } from "../apps/ScriptApproval.js";

/** Resolve macro command text from an item or raw item data, checking dae and legacy itemacro flag paths. */
export function getItemMacroCommand(source: unknown): string | undefined {
  const s = source as Record<string, any> | null | undefined;
  return s?.flags?.dae?.macro?.command
    ?? s?.flags?.itemacro?.macro?.command
    ?? s?.flags?.itemacro?.macro?.data?.command;
}

/**
 * Walk an effect's origin chain to find the originating Item.
 * Falls back to the effect's recorded source (lib/effectSource.ts): the live item, else one built from its card's
 * snapshot or the item copy older effects carry.
 */
export async function resolveItemFromEffect(
  effectData: ActiveEffect.Source,
  actor?: Actor.Implementation
): Promise<Item.Implementation | null> {
  // Follow the origin trail backwards through nested ActiveEffects
  let source: any | undefined = effectData.origin ? await fromUuid(effectData.origin) : undefined;
  let count: number;
  for (count = 0; count < 10 && source instanceof ActiveEffect && !(source.parent instanceof Item); count++) {
    const newSource: any = await fromUuid(source.origin);
    if (!newSource) source = source.parent;
    else source = newSource;
  }
  if (count === 10) {
    console.warn("dae | resolveItemFromEffect | too many levels of origin", effectData);
  } else if (source instanceof Item) return source as Item.Implementation;
  else if (source?.parent instanceof Item) return source.parent as Item.Implementation;
  else if (source?.item instanceof Item) return source.item as Item.Implementation;

  const item = getEffectItem(effectData);
  if (item) return item;
  // An old effect's item copy, when its source names no actor.
  const itemData = effectData.flags?.dae?.itemData as Item.CreateData | undefined;
  if (itemData && actor) {
    return new CONFIG.Item.documentClass(itemData, { parent: actor }) as Item.Implementation;
  }

  return null;
}

/** Create a synthetic script Macro from command text. */
export function createSyntheticMacro(command: string, name = "DAE-Item-Macro"): Macro.Implementation {
  return new CONFIG.Macro.documentClass({
    name,
    type: "script",
    img: null,
    command,
    author: game.user?.id,
    ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER },
    flags: { dnd5e: { itemMacro: true } }
  }) as Macro.Implementation;
}

/** A macro that does nothing, for script text refused (its user is told) */
function refusedMacro(name: string): Macro.Implementation {
  notifyRefused(name);
  return createSyntheticMacro("return;", name);
}

/** A function path, optionally called with quoted string arguments: nothing else is spliced into code */
const FUNCTION_PATH = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*(\(\s*("[^"\\]*"\s*(,\s*"[^"\\]*"\s*)*)?\))?$/;
export function isFunctionPath(functionPath: string): boolean {
  return FUNCTION_PATH.test(functionPath.trim());
}

/**
 * A synthetic Macro for stored script text, if it may run on this client (lib/scriptApproval.ts); otherwise one that
 * does nothing, and the user is told
 * @param document the document the text is stored on, for its compendium source
 */
export async function createCheckedMacro(command: string, document?: foundry.abstract.Document.Any | null, name = "DAE-Item-Macro"): Promise<Macro.Implementation> {
  const check = await checkScript(command, { document });
  if (check.allowed) return createSyntheticMacro(command, name);
  const label = document && "name" in document && typeof document.name === "string" ? document.name : name;
  requestApproval({ text: command, name: label, kind: "macro", source: document?.uuid ?? undefined });
  return refusedMacro(label);
}

/**
 * Create a synthetic script Macro that calls a global function.
 * Supports paths like "myModule.myFunction" or "myModule.myFunction("arg1", "arg2")".
 */
export function createFunctionMacro(functionPath: string): Macro.Implementation {
  if (!isFunctionPath(functionPath)) return refusedMacro(`function.${functionPath}`);
  return createSyntheticMacro(
    `return await ${functionPath}.bind(this)({ speaker, actor, token, character, item, args, scope })`,
    "DAE-Function-Macro"
  );
}

/**
 * Resolve a world or compendium Macro by name or UUID.
 * If the UUID points to an Item, extracts the macro command from its flags.
 */
export async function resolveWorldMacro(nameOrUuid: string): Promise<Macro.Implementation | undefined> {
  const macro = game.macros?.getName(nameOrUuid);
  if (macro) return macro;
  const doc = await fromUuid(nameOrUuid);
  if (doc instanceof Macro) return doc as Macro.Implementation;
  if (doc instanceof Item) {
    const macroData = (doc as any).flags?.dae?.macro ?? (doc as any).flags?.itemacro?.macro as Macro.CreateData;
    // Built for the user running it (stored macro data may carry no ownership), and the item's flag is not changed
    if (macroData?.command) return createCheckedMacro(macroData.command, doc, macroData.name || undefined);
  }
  return undefined;
}

/**
 * Resolve an ItemMacro's command text from multiple sources:
 * effect flags → item flags → DAE itemData fallback → origin chain → activity parent.
 */
export async function resolveItemMacroCommand(
  item: Item.Implementation | null | undefined,
  effectData?: ActiveEffect.Source,
  effectUuid?: string
): Promise<string | undefined> {
  // Try effect-level itemMacro flag
  let command = effectData?.flags?.dae?.itemMacro as string | undefined;
  if (command) return command;

  // Try resolving item from effectUuid if not provided
  if (!item && effectUuid) {
    const effect = fromUuidSync(effectUuid);
    if (effect instanceof ActiveEffect && effect.parent instanceof Item) {
      item = effect.parent as Item.Implementation;
    }
  }

  // Try item flags
  command = getItemMacroCommand(item);
  if (command) return command;

  // Try DAE itemData stored in effect flags
  const itemData = effectData?.flags?.dae?.itemData;
  if (itemData) {
    command = getItemMacroCommand(itemData);
    if (command) return command;
  }

  // Last ditch: resolve from origin chain
  if (!item && effectData?.origin) {
    warn("resolveItemMacroCommand: fetching item from effectData/origin", effectData.origin);
    const itemOrEffect = fromUuidSync(effectData.origin);
    if (itemOrEffect instanceof CONFIG.Item.documentClass) {
      item = itemOrEffect as Item.Implementation;
    }
    if (!item) {
      const activityUuid = getEffectSource(effectData).activityUuid;
      if (activityUuid) {
        const activity = fromUuidSync(activityUuid);
        // @ts-expect-error no dnd5e-types for activity.item
        if (activity) item = activity.item as Item.Implementation;
      }
    }
    command = getItemMacroCommand(item);
    if (command) return command;
  }

  // Check effect-level flag one more time (may have been set elsewhere)
  return effectData?.flags?.dae?.itemMacro as string | undefined;
}

/**
 * Resolve an ActivityMacro's command text from the activity UUID stored in effect flags.
 */
export async function resolveActivityMacroCommand(effectData?: ActiveEffect.Source): Promise<string | undefined> {
  const activityUuid = getEffectSource(effectData).activityUuid;
  if (!activityUuid) return undefined;
  const activity: any = await fromUuid(activityUuid);
  return activity?.macro?.command as string | undefined;
}

/**
 * High-level macro resolver. Given a change key and name, resolves the appropriate Macro instance.
 * Handles macro.execute (world/compendium), macro.itemMacro (item flags), and macro.activityMacro (activity).
 */
export async function resolveMacro(
  changeKey: string,
  name: string,
  item: Item.Implementation | null | undefined,
  effectData?: ActiveEffect.Source,
  effectUuid?: string
): Promise<Macro.Implementation | undefined> {
  if (changeKey.includes("macro.execute")) {
    return resolveWorldMacro(name);
  }

  let macroCommand: string | undefined;
  if (changeKey.startsWith("macro.activityMacro")) {
    macroCommand = await resolveActivityMacroCommand(effectData);
  } else if (changeKey.startsWith("macro.itemMacro")) {
    macroCommand = await resolveItemMacroCommand(item, effectData, effectUuid);
  }

  // Fallback: try resolving name as UUID to a Macro or Item
  let source: foundry.abstract.Document.Any | null | undefined = item ?? (effectUuid ? fromUuidSync(effectUuid) as ActiveEffect.Implementation | null : undefined);
  if (!macroCommand) {
    const doc = await fromUuid(name);
    // A Macro document runs as itself: Foundry checks its approval
    if (doc instanceof Macro) return doc as Macro.Implementation;
    if (doc instanceof Item) { macroCommand = getItemMacroCommand(doc); source = doc; }
  }

  if (!macroCommand) {
    warn(`resolveMacro: No macro found for ${changeKey}, item ${item?.name}`);
    macroCommand = `if (!args || args[0] === "on") {ui.notifications.warn(${JSON.stringify(`${changeKey} | No macro found for item ${item?.name ?? "unknown"}`)});}`;
    return createSyntheticMacro(macroCommand);
  }

  return createCheckedMacro(macroCommand, source);
}
