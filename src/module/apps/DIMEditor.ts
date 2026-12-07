import { debug } from "../../dae.js";
import { getItemMacroCommand } from "../dae.js";
import { approvalEnforced, approveScript, checkScript, recordAuthored } from "../lib/scriptApproval.js";
import ApplicationV2 = foundry.applications.api.ApplicationV2;
import HandlebarsApplicationMixin = foundry.applications.api.HandlebarsApplicationMixin;

declare module "fvtt-types/configuration" {
  namespace Hooks {
    interface ApplicationV2Config {
      DIMEditor: DIMEditor;
    }
  }
}

const WeirdIntermediate: HandlebarsApplicationMixin.Mix<typeof ApplicationV2> = HandlebarsApplicationMixin(ApplicationV2);

export class DIMEditor extends WeirdIntermediate {
  document: Item.Implementation; // could be an activity too
  initialCommand?: string;
  editorName?: string;
  editorImg?: string;
  onSubmitCallback?: (command: string) => void;
  onCancelCallback?: () => void;
  submitted: boolean = false;

  static override DEFAULT_OPTIONS = {
    classes: ["macro-config", "dimeditor"],
    tag: "form",
    window: {
      contentClasses: ["standard-form"],
      resizable: true
    },
    position: {
      width: 560,
      height: 480
    },
    form: {
      closeOnSubmit: true,
      handler: this.#processSubmitData
    },
    actions: { approveScript: DIMEditor.#onApprove }
  };

  static override PARTS = {
    body: {template: "./modules/dae/templates/DIMEditor.hbs", root: true},
    footer: {template: "templates/generic/form-footer.hbs"}
  };

  constructor(options) {
    super(options);
    this.document = options.document;
    // Callback mode — operate on a value string instead of a document's flags.dae.macro.
    // When initialCommand is provided, getMacro returns a synthetic Macro and updateMacro
    // resolves via onSubmitCallback rather than writing to a document.
    this.initialCommand = options.initialCommand;
    this.editorName = options.name;
    this.editorImg = options.img;
    this.onSubmitCallback = options.onSubmit;
    this.onCancelCallback = options.onCancel;
  }

  override _initializeApplicationOptions(options) {
    options = super._initializeApplicationOptions(options);
    const suffix = options.document?.uuid ?? options.uniqueIdSuffix ?? foundry.utils.randomID();
    options.uniqueId = `${this.constructor.name}-${suffix.replaceAll(".", "-")}`;
    return options;
  }

  async render(options) {
    Hooks.once("renderDIMEditor", (app, html, data, options) => {
      // Marked as any because technically they want an actual MacroConfig version of things
      Hooks.callAll("renderMacroConfig", app as any, html, data as any, options as any)
    });
    return super.render(options)
  }

  async _prepareContext(options) {
    const context: any = await super._prepareContext(options);
    context.editorLang = "javascript";
    context.macro = this.getMacro();
    context.macroSchema = Macro.schema;
    context.buttons = [{
      type: "submit", icon: "fa-solid fa-save", label: "MACRO.Save"
    }];
    // Script approval: whether this text runs for everyone (lib/scriptApproval.ts)
    const command = context.macro?.command;
    if (approvalEnforced() && command?.trim()) {
      const document = this.document instanceof foundry.abstract.Document ? this.document : undefined;
      const { reason } = await checkScript(command, { document });
      const approved = reason === "approved" || reason === "trusted" || reason === "compendium";
      context.approval = { label: game.i18n?.localize(approved ? "dae.scriptApproval.Approved" : "dae.scriptApproval.NotApproved"), canApprove: !approved && !!game.user?.isGM };
    }
    return context;
  }

  static async #onApprove(this: DIMEditor) {
    const command = this.form ? new foundry.applications.ux.FormDataExtended(this.form).get("command") as string : undefined;
    if (command && await approveScript(command)) this.render({ force: false });
  }

  static async #processSubmitData(this: DIMEditor, _event: Event, form: HTMLFormElement) {
    const command = new foundry.applications.ux.FormDataExtended(form)?.get("command") as string;
    await this.updateMacro(command);
  }

  async updateMacro(command: string) {
    recordAuthored([command]);
    if (this.onSubmitCallback) {
      this.submitted = true;
      this.onSubmitCallback(command);
      return;
    }
    let item = this.document;
    let macro: Macro.Implementation = this.getMacro();

    debug("DIMEditor | updateMacro  | ", { command, item, macro });
    if (macro.command !== command) {
        await this.setMacro(new Macro({
          name: this.document.name,
          img: this.document.img,
          type: "script",
          scope: "global",
          command,
          author: game.user?.id,
          ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER }
        }, {}));
    }
  }

  hasMacro() {
    if (this.initialCommand !== undefined) return !!this.initialCommand;
    return !!getItemMacroCommand(this.document);
  }

  getMacro(): Macro.Implementation {
    if (this.initialCommand !== undefined) {
      return new Macro.implementation({
        name: this.editorName ?? "Macro",
        img: this.editorImg ?? "icons/svg/dice-target.svg",
        type: "script",
        scope: "global",
        command: this.initialCommand,
      }, {});
    }
    // @ts-expect-error `macroData` is on the Activity pseudo-document with midi installed
    if (globalThis.MidiQOL?.activityTypes && this.document?.macroData) return this.document.macro;
    let macroData = this.document.flags?.dae?.macro ?? this.document.flags?.itemacro?.macro;

    macroData = foundry.utils.mergeObject(macroData ?? {}, { img: this.document.img, name: this.document.name, scope: "global", type: "script" });
    debug("DIMEditor | getMacro | ", { macroData });
    return new Macro.implementation(macroData, {});
  }

  async setMacro(macro: Macro.Implementation) {
    // @ts-expect-error `macroData` is on the Activity pseudo-document with midi installed
    if (this.document.macroData) {
      // @ts-expect-error `macroData` is on the Activity pseudo-document with midi installed
      await this.document.update({ "macroData.name": macro.name, "macroData.command": macro.command });
    } else if (macro instanceof Macro) {
      await this.document.setFlag?.("dae", "macro", macro.toObject());
    }
  }

  override async _preClose(options): Promise<void> {
    await super._preClose(options);
    if (this.onCancelCallback && !this.submitted) {
      this.onCancelCallback();
    }
  }

}