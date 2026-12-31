import { SessionSlot as Slot, type SenderSlotOptions as SlotOptions } from "../../network/dc/pool/SessionSlot";
import type { MTProtoSender } from "./MTProtoSender";

export { SlotRemovedError, type SenderSlotDeathReason, type SenderSlotState } from "../../network/dc/pool/SessionSlot";

export type SenderSlotOptions = SlotOptions<MTProtoSender>;
export type SessionSlot = Slot<MTProtoSender>;
export const SessionSlot = Slot<MTProtoSender>;

export { SessionSlot as SenderSlot };
