import { createHash } from "node:crypto";
import { canOperate, type OperationsPermission } from "@yubie/domain";

/**
 * The one narrow command phase two admits (Operations OS 05 and 06): ask the
 * worker to re-sync one read projection. It changes no business state.
 *
 * The actor is never taken from the body. Callers resolve it from the verified
 * staff session, and the same command id with the same content must return the
 * existing receipt while changed content conflicts.
 */
export const SHEETS_COMMAND_SCHEMA_VERSION = 1;
export const SHEETS_COMMAND_TYPES = ["sheets.projection.resync"] as const;
export type SheetsCommandType = (typeof SHEETS_COMMAND_TYPES)[number];

/**
 * `sheets:sync` is allocated by the integration owner in the domain role map.
 * Until it exists there, canOperate denies every role, so the command stays closed.
 */
export const SHEETS_COMMAND_PERMISSIONS: Readonly<Record<SheetsCommandType, OperationsPermission>> = {
  "sheets.projection.resync": "sheets:sync" as OperationsPermission,
};

export interface SheetsCommand {
  readonly schemaVersion: typeof SHEETS_COMMAND_SCHEMA_VERSION;
  readonly commandId: string;
  readonly type: SheetsCommandType;
  readonly targetId: string;
  readonly expectedVersion: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

export class SheetsCommandError extends Error {
  readonly issue = "invalid_schema" as const;

  constructor(readonly detail: string) {
    super(`Invalid sheets command: ${detail}`);
    this.name = "SheetsCommandError";
  }
}

const COMMAND_KEYS = ["schemaVersion", "commandId", "type", "targetId", "expectedVersion", "payload"] as const;
const COMMAND_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const PROJECTION_VIEW_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const REASON_MAX_LENGTH = 300;
const PAYLOAD_KEYS: Readonly<Record<SheetsCommandType, readonly string[]>> = { "sheets.projection.resync": ["reason"] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Strict: every field must be known and well typed. Unknown fields, including actor or role, are rejected. */
export function normalizeSheetsCommand(input: unknown): SheetsCommand {
  if (!isRecord(input)) throw new SheetsCommandError("body must be an object");
  const keys = Object.keys(input);
  if (keys.length !== COMMAND_KEYS.length || !COMMAND_KEYS.every((key) => Object.hasOwn(input, key))) throw new SheetsCommandError("unknown or missing field");
  if (input.schemaVersion !== SHEETS_COMMAND_SCHEMA_VERSION) throw new SheetsCommandError("unsupported schemaVersion");
  if (typeof input.type !== "string" || !SHEETS_COMMAND_TYPES.includes(input.type as SheetsCommandType)) throw new SheetsCommandError("unsupported command type");
  const type = input.type as SheetsCommandType;
  if (typeof input.commandId !== "string" || !COMMAND_ID_PATTERN.test(input.commandId)) throw new SheetsCommandError("invalid commandId");
  if (typeof input.targetId !== "string" || !PROJECTION_VIEW_PATTERN.test(input.targetId)) throw new SheetsCommandError("invalid targetId");
  if (typeof input.expectedVersion !== "number" || !Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 0) throw new SheetsCommandError("invalid expectedVersion");
  if (!isRecord(input.payload)) throw new SheetsCommandError("payload must be an object");
  const payloadKeys = Object.keys(input.payload);
  if (!payloadKeys.every((key) => PAYLOAD_KEYS[type].includes(key))) throw new SheetsCommandError(`payload field not allowed for ${type}`);

  const payload: Record<string, unknown> = {};
  if (payloadKeys.includes("reason")) {
    const reason = input.payload.reason;
    if (typeof reason !== "string" || reason.length < 1 || reason.length > REASON_MAX_LENGTH || CONTROL_CHARACTERS.test(reason)) throw new SheetsCommandError("invalid reason");
    payload.reason = reason;
  }
  return Object.freeze({
    schemaVersion: SHEETS_COMMAND_SCHEMA_VERSION,
    commandId: input.commandId,
    type,
    targetId: input.targetId,
    expectedVersion: input.expectedVersion,
    payload: Object.freeze(payload),
  });
}

/** Identity of the intent: the same command id and the same hash is a replay; a different hash is a conflict. */
export function sheetsCommandHash(command: SheetsCommand): string {
  const payload = Object.keys(command.payload).sort().map((key) => [key, command.payload[key] ?? null]);
  return createHash("sha256").update(JSON.stringify([command.schemaVersion, command.type, command.targetId, command.expectedVersion, payload])).digest("hex");
}

export type SheetsCommandReplay = "accept" | "return_receipt" | "conflict";

export function sheetsCommandReplayDecision(stored: { readonly requestHash: string } | null, incoming: SheetsCommand): SheetsCommandReplay {
  if (!stored) return "accept";
  return stored.requestHash === sheetsCommandHash(incoming) ? "return_receipt" : "conflict";
}

export type SheetsCommandAuthorizer = (roles: readonly string[], permission: OperationsPermission) => boolean;

/** Deny by default. The domain role map is the only source of authorization. */
export function canSubmitSheetsCommand(roles: readonly string[], type: SheetsCommandType, authorize: SheetsCommandAuthorizer = canOperate): boolean {
  return authorize(roles, SHEETS_COMMAND_PERMISSIONS[type]);
}
