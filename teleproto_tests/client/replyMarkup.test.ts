import { expect, test } from "vitest";
import { Api, Button, InlineKeyboard } from "../../teleproto";
import { buildReplyMarkup } from "../../teleproto/client/methods/buttons";
import { answering, inputUser } from "./answering";
import { MessageButton } from "../../teleproto/tl/custom/messageButton";

const inline = Button.inline("I");
const { button: normal } = Button.text("N");
const textsOf = (markup: any) => markup.rows.map(({ buttons }: any) => buttons.map(({ text }: any) => text));

test("a button, a row and a grid become the rows of one keyboard", () => {
    for (const [buttons, rows] of [[inline, [["I"]]], [[inline, inline], [["I", "I"]]], [[[inline], [], [inline, inline]], [["I"], ["I", "I"]]]] as const) {
        const markup = buildReplyMarkup(buttons as never);
        expect(markup).toBeInstanceOf(Api.ReplyInlineMarkup);
        expect(textsOf(markup)).toEqual(rows);
    }
    expect(textsOf(buildReplyMarkup([[Button.text("A"), normal]] as never))).toEqual([["A", "N"]]);
});

test("the last button that says something about the keyboard decides", () => {
    const markup = buildReplyMarkup([[Button.text("A", true, true), Button.text("B", false)], [Button.text("C", undefined, undefined, true)]]);
    expect(markup).toMatchObject({ className: "ReplyKeyboardMarkup", resize: false, singleUse: true, selective: true });
});

test("inline and normal buttons do not go together", () => {
    expect(() => buildReplyMarkup([[inline, normal]] as never)).toThrow("You cannot mix inline with normal buttons");
    expect(() => buildReplyMarkup([[inline, normal]] as never, true)).toThrow("You cannot use non-inline buttons here");
    expect(() => buildReplyMarkup(Button.text("A"), true)).toThrow("You cannot use non-inline buttons here");
});

test("ready markups, keyboards and buttons of messages are taken as they are", () => {
    const hide = Button.clear();
    expect(buildReplyMarkup(undefined)).toBeUndefined();
    expect(buildReplyMarkup(hide)).toBe(hide);
    expect(textsOf(buildReplyMarkup(new InlineKeyboard([[inline]])))).toEqual([["I"]]);
    const { client } = answering();
    expect(textsOf(buildReplyMarkup(new MessageButton(client, inline, inputUser(9), undefined, 5) as never))).toEqual([["I"]]);
});
