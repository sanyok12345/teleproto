import { Api } from "../../tl";
import type { ButtonLike, MarkupLike } from "../../define";
import { Button } from "../../tl/custom/button";
import { InlineKeyboard, ReplyKeyboard } from "../../tl/custom/keyboard";
import { MessageButton } from "../../tl/custom/messageButton";
import { isArrayLike, unionId } from "../../Helpers";

type RawButton = Api.KeyboardButton | Api.KeyboardInlineButton;

function toGrid(buttons: ButtonLike | ButtonLike[] | ButtonLike[][]): ButtonLike[][] {
    if (!isArrayLike<ButtonLike | ButtonLike[]>(buttons)) return [[buttons]];
    return (isArrayLike(buttons[0]) ? buttons : [buttons]) as ButtonLike[][];
}

function toRawButtons(row: ButtonLike[]): RawButton[] {
    const raw: RawButton[] = [];
    for (const item of row) {
        const button = item instanceof Button || item instanceof MessageButton ? item.button : item;
        if (button instanceof Api.KeyboardInlineButton || button instanceof Api.KeyboardButton) raw.push(button);
    }
    return raw;
}

function keyboardOptions(grid: ButtonLike[][]): Pick<Button, "resize" | "singleUse" | "selective"> {
    const options: Pick<Button, "resize" | "singleUse" | "selective"> = { resize: undefined, singleUse: undefined, selective: undefined };
    for (const button of grid.flatMap((row) => [...row])) {
        if (!(button instanceof Button)) continue;
        options.resize = button.resize ?? options.resize;
        options.singleUse = button.singleUse ?? options.singleUse;
        options.selective = button.selective ?? options.selective;
    }
    return options;
}

/**
 * Converts a flexible button input into a Telegram {@link Api.TypeReplyMarkup}.
 *
 * Accepts a single button, a row of buttons, a grid (array of rows), or an existing
 * `ReplyMarkup` object. Automatically detects whether buttons are inline or normal
 * and wraps them in the appropriate markup type.
 *
 * @param buttons - The button(s) to convert. Can be a {@link ButtonLike}, an array, or a 2D array.
 * @param inlineOnly - If `true`, forces inline-only mode (throws if normal buttons are found).
 * @returns The constructed reply markup, or `undefined` if no buttons were provided.
 * @hidden
 */
export function buildReplyMarkup(
    buttons: MarkupLike | undefined,
    inlineOnly: boolean = false
): Api.TypeReplyMarkup | undefined {
    if (buttons == undefined) return undefined;
    if (buttons instanceof InlineKeyboard || buttons instanceof ReplyKeyboard) {
        const markup = buttons.build();
        if (inlineOnly && markup instanceof Api.ReplyKeyboardMarkup) {
            throw new Error("You cannot use non-inline buttons here");
        }
        return markup;
    }
    if ("SUBCLASS_OF_ID" in buttons && buttons.SUBCLASS_OF_ID === unionId("ReplyMarkup")) return buttons as Api.TypeReplyMarkup;

    const grid = toGrid(buttons as ButtonLike | ButtonLike[] | ButtonLike[][]);
    const rows = grid.map(toRawButtons).filter((row) => row.length);
    const isInline = rows.some((row) => row.some((button) => button instanceof Api.KeyboardInlineButton));
    const isNormal = rows.some((row) => row.some((button) => button instanceof Api.KeyboardButton));
    if (inlineOnly && isNormal) throw new Error("You cannot use non-inline buttons here");
    if (isInline && isNormal) throw new Error("You cannot mix inline with normal buttons");
    if (isInline) {
        return new Api.ReplyInlineMarkup({
            rows: rows.map((row) => new Api.KeyboardInlineButtonRow({ buttons: row as Api.KeyboardInlineButton[] })),
        });
    }
    return new Api.ReplyKeyboardMarkup({
        rows: rows.map((row) => new Api.KeyboardButtonRow({ buttons: row as Api.KeyboardButton[] })),
        ...keyboardOptions(grid),
    });
}
