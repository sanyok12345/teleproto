import type { StoredUpdateState } from "../../../sessions/Session";
import type { TelegramClient } from "../../TelegramClient";
import type { MessageBox } from "./MessageBox";

const SAVE_DELAY_MS = 50;
const MAX_SAVE_DELAY_MS = 1000;
const PAUSE_PER_SAVE = 20;

export class StateSaver {
    private timer?: NodeJS.Timeout;
    private delayMs = SAVE_DELAY_MS;

    constructor(
        private readonly client: TelegramClient,
        private readonly box: MessageBox
    ) {}

    saveSoon(): void {
        if (this.timer) return;
        this.timer = setTimeout(() => this.save(), this.delayMs);
        this.timer.unref?.();
    }

    save(): void {
        clearTimeout(this.timer);
        this.timer = undefined;
        const startedAt = Date.now();
        const state = this.box.snapshot();
        if (!state) return;
        this.store(state);
        this.delayMs = Math.min(Math.max((Date.now() - startedAt) * PAUSE_PER_SAVE, SAVE_DELAY_MS), MAX_SAVE_DELAY_MS);
    }

    forget(): void {
        this.store(undefined);
    }

    private store(state: StoredUpdateState | undefined): void {
        try {
            this.client.session.setUpdateState(state);
        } catch (error) {
            this.client._log.warn(`Failed to save update state: ${error}`);
        }
    }
}
