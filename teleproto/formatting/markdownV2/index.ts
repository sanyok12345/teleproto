import type { Syntax } from "../model";
import { normalize } from "../normalize/normalize";
import { toWellFormed } from "../unicode";
import { parseMarkdownV2 } from "./parseMarkdownV2";
import { renderMarkdownV2 } from "./renderMarkdownV2";

export { parseMarkdownV2, renderMarkdownV2 };

export const markdownV2: Syntax = {
    parse: (source, options) => normalize(parseMarkdownV2(toWellFormed(source), options)),
    render: renderMarkdownV2,
};
