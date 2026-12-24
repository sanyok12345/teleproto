import type { Syntax } from "../model";
import { normalize } from "../normalize/normalize";
import { toWellFormed } from "../unicode";
import { parseHtml } from "./parseHtml";
import { renderHtml } from "./renderHtml";

export { parseHtml, renderHtml };

export const html: Syntax = {
    parse: (source, options) => normalize(parseHtml(toWellFormed(source), options)),
    render: renderHtml,
};
