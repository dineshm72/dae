import { daeSpecialDurations } from '../../dae.js';
import { teleportToToken, blindToken, restoreVision, setTokenVisibility, setTileVisibility, moveToken, renameToken, getTokenFlag, setTokenFlag, setFlag, unsetFlag, getFlag, deleteActiveEffect, createToken, teleportToken, deleteItemActiveEffects } from '../../module/daeMacros.js';
import { convertDuration } from '../GMAction.js';
import { ActiveEffects } from '../apps/ActiveEffects.js';
import { BooleanFormulaField, DAEActiveEffectConfig, addAutoFields, otherFieldsMap, registerFieldEditor } from '../apps/DAEActiveEffectConfig.js';
import { DIMEditor } from '../apps/DIMEditor.js';
import { DAEConditionBuilder } from '../apps/ConditionBuilder.js';
import { daeMacro, doEffects, daeSystemClass, actionQueue, actorFromUuid, doActivityEffects, localizationMap, getItemMacroCommand, allMacroEffects, macroDestination, usesLegacyApplication, setApplicationMode, applicationModeOf, convertToOriginReplacement } from '../dae.js';
import * as atlMigration from '../atlMigration.js';
import { ValidSpec, wildcardEffects } from '../Systems/DAESystem.js';
import { enumerateBaseValues } from '../dae.js';
import { expireEffect, isEffectExpired, isTransferEffect, hasDuration, hasExpiry } from '../specialDurations.js';
import { migrateEffectData, migrateActor, migrateItem, migrateWorld } from '../migration.js';
import { resolveItemFromEffect, resolveMacro, resolveWorldMacro, resolveItemMacroCommand, resolveActivityMacroCommand, createSyntheticMacro, createFunctionMacro, createCheckedMacro, isFunctionPath } from '../lib/macroResolution.js';
import { allowForSession, useSessionAllowance, approvalEnforced, approveScript, checkScript, notifyRefused, recordAuthored, scriptHash, scriptTexts } from '../lib/scriptApproval.js';
import { evaluateExpression, checkExpression, READ_METHODS } from '../lib/safeEval.js';
import { clearPending, pendingHashes, requestApproval, reviewWorld, showPending, unapprovedInWorld, ScriptApprovalApp } from '../apps/ScriptApproval.js';
import { registerChangeHandler, getChangeHandler, changeHandlerRegistry } from '../lib/changeHandlerRegistry.js';
import { effectMatchesSource, getActorItemData, getEffectItem, getEffectItemData, getEffectSource, getMessageItemData } from '../lib/effectSource.js';
import { calibratePhases, calibrateActor, misphaseReport, collapsePaths } from '../lib/phaseCalibration.js';

const API = {
  /** Approval of script text stored on documents (lib/scriptApproval.ts): check before running, record at an editor's save */
  scriptApproval: {
    get enforced() { return approvalEnforced(); },
    check: checkScript,
    record: recordAuthored,
    approve: approveScript,
    /** Let texts run on this client until it reloads, recording nothing (for test modules) */
    allowForSession,
    /** Whether texts allowed for the session count (off for approval's own tests) */
    useSessionAllowance,
    hash: scriptHash,
    texts: scriptTexts,
    notifyRefused,
    /** A `function.` macro name is a plain function path (optionally called with quoted strings) */
    isFunctionPath,
    /** A macro for stored text if it may run here, else one that does nothing (the user told, a GM asked) */
    createCheckedMacro,
    /** The GM's approval window: ask for text to be approved, show it, list the world's unapproved text */
    request: requestApproval,
    show: showPending,
    reviewWorld,
    unapprovedInWorld,
    get pending() { return pendingHashes(); },
    get window() { return ScriptApprovalApp.instance; },
    clearPending
  },
  /**
   * Evaluate an expression stored on a document (a condition): names from `sandbox`, then Math. With script approval
   * on, only the checked subset runs unless the text is approved (lib/safeEval.ts); off, it runs as written.
   */
  evaluateExpression,
  /** The checked code for an expression, or why it is refused */
  checkExpression,
  /** Methods an expression may call on any value */
  get readMethods(): ReadonlySet<string> { return READ_METHODS; },
  /** Investigation tool: map dnd5e derived-data steps to the paths they write. Read-only. */
  calibratePhases,
  calibrateActor,
  misphaseReport,
  collapsePaths,
  ActiveEffects(document: Actor.Implementation | Item.Implementation) {
    return new ActiveEffects({document});
  },
  get actionQueue() { return actionQueue },
  get allValidSpecKeys() {
    return [...otherFieldsMap.keys()].concat(Object.keys(ValidSpec.actorSpecs["union"].allSpecsObj))
  },
  DAEActiveEffectConfig(document: ActiveEffect.Implementation, options: Partial<foundry.applications.sheets.ActiveEffectConfig.Configuration> = {}) {
    return new DAEActiveEffectConfig({ document, ...options });
  },
  get DIMEditor() { return DIMEditor },
  /** The active system class. Replaces the former `globalThis.daeSystems` registry. */
  get systemClass() { return daeSystemClass },
  get daeCustomEffect() {
    return daeSystemClass.daeCustomEffect;
  },
  daeSpecialDurations() {
    return daeSpecialDurations;
  },
  evalExpression(): (input: string, context: any, depth?: number) => string {
    return daeSystemClass.safeEvalExpression.bind(daeSystemClass);
  },
  get localizationMap() { return localizationMap },
  get otherValidSpecKeys() { return [...otherFieldsMap.keys()] },
  get ValidSpec() { return ValidSpec },
  get wildcardBaseEffects(): RegExp[] {
    return wildcardEffects;
  },
  actorFromUuid,
  addAutoFields,
  get changeHandlerRegistry() { return changeHandlerRegistry },
  createFunctionMacro,
  createSyntheticMacro,
  get allMacroEffects() { return allMacroEffects },
  BooleanFormulaField,
  blindToken,
  convertDuration,
  createToken,
  daeMacro,
  deleteActiveEffect,
  deleteItemActiveEffects,
  doActivityEffects,
  doEffects,
  effectMatchesSource,
  enumerateBaseValues,
  expireEffect,
  getActorItemData,
  getChangeHandler,
  getEffectItem,
  getEffectItemData,
  getEffectSource,
  getFlag,
  getItemMacroCommand,
  getMessageItemData,
  getTokenFlag,
  hasDuration,
  hasExpiry,
  isEffectExpired,
  isTransferEffect,
  get macroDestination() { return macroDestination },
  moveToken,
  registerChangeHandler,
  registerFieldEditor,
  DAEConditionBuilder,
  renameToken,
  resolveActivityMacroCommand,
  resolveItemFromEffect,
  resolveItemMacroCommand,
  resolveMacro,
  resolveWorldMacro,
  restoreVision,
  setFlag,
  setApplicationMode,
  applicationModeOf,
  convertToOriginReplacement,
  setTileVisibility,
  setTokenFlag,
  setTokenVisibility,
  teleportToken,
  teleportToToken,
  unsetFlag,
  usesLegacyApplication,
  migrateEffectData,
  migrateActor,
  migrateItem,
  migrateWorld,
  // ATL → token.* migration surface (see Changelog 14.0.10).
  atlMigration,
};

export default API;
