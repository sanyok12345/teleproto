import { FormattingError } from "../FormattingError";
import type { DateFormat } from "../model";

export const NO_DATE_FORMAT: DateFormat = {
    relative: false,
    shortTime: false,
    longTime: false,
    shortDate: false,
    longDate: false,
    dayOfWeek: false,
};

export function parseDateFormat(format: string): DateFormat {
    if (format === "r" || format === "R") return { ...NO_DATE_FORMAT, relative: true };
    const result = { ...NO_DATE_FORMAT };
    for (const char of format) {
        switch (char) {
            case "t":
                result.shortTime = true;
                break;
            case "T":
                result.longTime = true;
                break;
            case "d":
                result.shortDate = true;
                break;
            case "D":
                result.longDate = true;
                break;
            case "w":
            case "W":
                result.dayOfWeek = true;
                break;
            default:
                throw new FormattingError("Invalid date format used");
        }
    }
    return result;
}

export function formatDateFormat(format: DateFormat): string {
    if (format.relative) return "r";
    return [
        format.dayOfWeek ? "w" : "",
        format.shortDate ? "d" : "",
        format.longDate ? "D" : "",
        format.shortTime ? "t" : "",
        format.longTime ? "T" : "",
    ].join("");
}
