import { approvalEnforced, approveScripts, checkScript, scriptHash, scriptTexts, vouchedBy } from "../lib/scriptApproval.js";
import { onExpressionRefused } from "../lib/safeEval.js";
import ApplicationV2 = foundry.applications.api.ApplicationV2;
import HandlebarsApplicationMixin = foundry.applications.api.HandlebarsApplicationMixin;

/*
 * The GM's side of script approval: one window listing script text waiting for approval (refused on this client, asked
 * for by a player, or found unapproved in the world), each shown in full with a checkbox. A player's client refused
 * a script whispers the GMs a note whose Review button adds it to that window.
 */

export interface ScriptRequest {
  text: string;
  name: string;
  kind: "macro" | "expression";
  /** Where it is stored, when known */
  source?: string;
  requestedBy?: string;
  count?: number;
}

const pending = new Map<string, ScriptRequest & { hash: string }>();
const asked = new Set<string>();
const REVIEWED_SETTING = "scriptApprovalReviewed";

const Base: HandlebarsApplicationMixin.Mix<typeof ApplicationV2> = HandlebarsApplicationMixin(ApplicationV2);

export class ScriptApprovalApp extends Base {
  static instance?: ScriptApprovalApp;
  /** The first review of a world: approving marks it done */
  firstReview = false;

  static override DEFAULT_OPTIONS = {
    id: "dae-script-approval",
    tag: "form",
    window: { title: "dae.scriptApproval.Title", contentClasses: ["standard-form"], resizable: true },
    position: { width: 640, height: 600 },
    form: { handler: ScriptApprovalApp.#onSubmit, closeOnSubmit: false },
    actions: { approveAll: ScriptApprovalApp.#onApproveAll }
  };

  static override PARTS = {
    body: { template: "./modules/dae/templates/ScriptApproval.hbs", scrollable: [".dae-script-list"] },
    footer: { template: "templates/generic/form-footer.hbs" }
  };

  override async _prepareContext(options) {
    const context = await super._prepareContext(options) as Record<string, unknown>;
    const kinds = { macro: game.i18n?.localize("dae.scriptApproval.Macro"), expression: game.i18n?.localize("dae.scriptApproval.Expression") };
    context.entries = [...pending.values()].map(e => ({ ...e, kindLabel: kinds[e.kind], selected: false }));
    context.intro = game.i18n?.format(this.firstReview ? "dae.scriptApproval.FirstReview" : "dae.scriptApproval.Intro", { count: String(pending.size) });
    context.buttons = [
      { type: "submit", icon: "fa-solid fa-check", label: "dae.scriptApproval.ApproveSelected" },
      { type: "button", action: "approveAll", icon: "fa-solid fa-check-double", label: "dae.scriptApproval.ApproveAll" }
    ];
    return context;
  }

  async approve(hashes: string[]) {
    const texts = hashes.map(h => pending.get(h)?.text).filter((t): t is string => !!t);
    if (texts.length) await approveScripts(texts);
    for (const h of hashes) pending.delete(h);
    if (this.firstReview) await game.settings?.set("dae", REVIEWED_SETTING, true);
    if (pending.size) this.render();
    else this.close();
  }

  static async #onSubmit(this: ScriptApprovalApp, _event: Event, form: HTMLFormElement) {
    const data = new foundry.applications.ux.FormDataExtended(form).object as Record<string, unknown>;
    const hashes = Object.entries(data).filter(([k, v]) => k.startsWith("approve.") && v).map(([k]) => k.slice(8));
    await this.approve(hashes);
  }

  static async #onApproveAll(this: ScriptApprovalApp) {
    await this.approve([...pending.keys()]);
  }

  override _onClose(options) {
    super._onClose(options);
    ScriptApprovalApp.instance = undefined;
  }
}

/** Show the waiting list to this GM */
export function showPending(firstReview = false) {
  if (!game.user?.isGM) return;
  const app = ScriptApprovalApp.instance ??= new ScriptApprovalApp();
  app.firstReview ||= firstReview;
  app.render({ force: true });
}

/**
 * A script was refused on this client: a GM gets it in the approval window, a player's GMs a whispered note (once a
 * session per text)
 */
export function requestApproval(request: ScriptRequest) {
  if (!approvalEnforced() || !request.text?.trim()) return;
  const hash = scriptHash(request.text);
  if (vouchedBy(hash)) return;
  if (game.user?.isGM) {
    const existing = pending.get(hash);
    if (existing) { existing.count = (existing.count ?? 1) + 1; return; }
    pending.set(hash, { ...request, hash });
    showPending();
    return;
  }
  if (asked.has(hash)) return;
  asked.add(hash);
  const gms = game.users?.filter(u => u.isGM).map(u => u.id!) ?? [];
  if (!gms.length) return;
  const content = `<p>${foundry.utils.escapeHTML(game.i18n?.format("dae.scriptApproval.Requested", { user: game.user?.name ?? "", name: request.name }) ?? "")}</p>`
    + `<button type="button" data-action="daeReviewScript"><i class="fa-solid fa-magnifying-glass"></i> ${game.i18n?.localize("dae.scriptApproval.Review")}</button>`;
  ChatMessage.create({ content, whisper: gms, flags: { dae: { scriptRequest: { ...request, requestedBy: game.user?.name } } } } as ChatMessage.CreateData)
    .catch(err => console.warn("dae | could not ask for script approval", err));
}

/** Text not vouched for in the world's items, actors and the world's own compendiums */
export async function unapprovedInWorld(): Promise<ScriptRequest[]> {
  const found = new Map<string, ScriptRequest>();
  const look = async (doc: foundry.abstract.Document.Any, name: string) => {
    for (const text of scriptTexts(doc.toObject())) {
      const hash = scriptHash(text);
      const seen = found.get(hash);
      if (seen) { seen.count = (seen.count ?? 1) + 1; continue; }
      if ((await checkScript(text, { document: doc })).allowed) continue;
      found.set(hash, { text, name, kind: "macro", source: doc.uuid ?? undefined, count: 1 });
    }
  };
  const actors: Actor.Implementation[] = [...(game.actors ?? [])];
  const items: Item.Implementation[] = [...(game.items ?? [])];
  for (const pack of game.packs ?? []) {
    if (pack.metadata.packageType !== "world" || !["Actor", "Item"].includes(pack.documentName)) continue;
    const docs = await pack.getDocuments();
    if (pack.documentName === "Actor") actors.push(...docs as Actor.Implementation[]);
    else items.push(...docs as Item.Implementation[]);
  }
  for (const actor of actors) {
    for (const item of actor.items) await look(item, `${item.name} (${actor.name})`);
    for (const effect of actor.effects) await look(effect, `${effect.name} (${actor.name})`);
  }
  for (const item of items) await look(item, item.name ?? "");
  return [...found.values()];
}

/** Put the world's unapproved text in the window */
export async function reviewWorld(firstReview = false) {
  if (!game.user?.isGM) return;
  for (const request of await unapprovedInWorld()) {
    const hash = scriptHash(request.text);
    if (!pending.has(hash)) pending.set(hash, { ...request, hash });
  }
  if (firstReview && !pending.size) { await game.settings?.set("dae", REVIEWED_SETTING, true); return; }
  showPending(firstReview);
}

/** What is waiting for this GM's approval (hashes) */
export function pendingHashes(): string[] { return [...pending.keys()]; }

/** For tests: forget what is waiting and close the window */
export async function clearPending() {
  pending.clear();
  await ScriptApprovalApp.instance?.close();
}

class ScriptReviewMenu extends ApplicationV2 {
  override async render() {
    await reviewWorld();
    showPending();
    return this;
  }
}

export function initScriptApprovalApps() {
  game.settings.register("dae", REVIEWED_SETTING, { scope: "world", config: false, type: Boolean, default: false });
  game.settings.registerMenu("dae", "scriptApprovalReview", {
    name: "dae.scriptApproval.ReviewMenu.Name",
    label: "dae.scriptApproval.ReviewMenu.Label",
    hint: "dae.scriptApproval.ReviewMenu.Hint",
    icon: "fa-solid fa-user-shield",
    type: ScriptReviewMenu,
    restricted: true
  });
  onExpressionRefused(text => requestApproval({ text, name: game.i18n?.localize("dae.scriptApproval.Expression") ?? "Expression", kind: "expression" }));
  Hooks.on("renderChatMessageHTML", (message: ChatMessage.Implementation, html: HTMLElement) => {
    const request = foundry.utils.getProperty(message, "flags.dae.scriptRequest") as ScriptRequest | undefined;
    const button = html.querySelector<HTMLButtonElement>("button[data-action=daeReviewScript]");
    if (!request || !button) return;
    if (!game.user?.isGM) { button.remove(); return; }
    button.addEventListener("click", () => {
      const hash = scriptHash(request.text);
      if (vouchedBy(hash)) { ui.notifications?.info(game.i18n?.localize("dae.scriptApproval.AlreadyApproved") ?? ""); return; }
      if (!pending.has(hash)) pending.set(hash, { ...request, hash });
      showPending();
    });
  });
  Hooks.once("ready", () => {
    if (!game.user?.isGM || game.users?.activeGM !== game.user || !approvalEnforced()) return;
    if (game.settings.get("dae", REVIEWED_SETTING)) return;
    reviewWorld(true).catch(err => console.warn("dae | script review failed", err));
  });
}
