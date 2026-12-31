import type { Call } from "../Call";
import { dcMigration } from "./dcMigration";
import { missingFileParts } from "./missingFileParts";
import { otherDc } from "./otherDc";
import { passingTrouble } from "./passingTrouble";
import { reCaptcha } from "./reCaptcha";
import { refusedEarlierMessage } from "./refusedEarlierMessage";
import { replacedSession } from "./replacedSession";

const TROUBLES = [replacedSession, refusedEarlierMessage, passingTrouble];
const REFUSALS = [otherDc, dcMigration, reCaptcha, missingFileParts];

export async function mayRepeat(error: unknown, call: Call): Promise<boolean> {
    for (const rule of TROUBLES) if (await rule(error, call)) return true;
    if (!call.repeats.another()) return false;
    for (const rule of REFUSALS) if (await rule(error, call)) return true;
    return false;
}
