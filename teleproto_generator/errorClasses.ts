const NAMES: Record<string, string> = {
    "2FA_CONFIRM_WAIT_%d": "TwoFaConfirmWait",
    "SLOWMODE_WAIT_%d": "SlowModeWait",
    "FLOOD_PREMIUM_WAIT_%d": "FloodWait",
    MSG_WAIT_FAILED: "MsgWait",
};

export const isRenamed = (error: string) => error in NAMES;

export function errorClassName(error: string): string {
    return `${NAMES[error] ?? error.replaceAll("%d", "").split("_").map(capitalized).join("")}Error`;
}

function capitalized(word: string): string {
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}
