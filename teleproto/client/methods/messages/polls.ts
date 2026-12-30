import { Api } from "../../../tl";
import type { DateLike, EntityLike, MessageIDLike } from "../../../define";
import type { TelegramClient } from "../../TelegramClient";
import { _parseMessageText, _prepareText } from "../messageParse";
import bigInt = require("big-integer");
import type { SendFileInterface } from "../uploads";
import type { Buffer } from "../../../platform";
import { getMessages } from "./history";
import { messageIdOf } from "./messageObjects";

export interface SendPollAnswer {
    text: string;
    media?: Api.TypeInputMedia;
}

/** Poll definition for {@link TelegramClient.sendPoll}. */
export interface SendPollParams {
    /** The poll question. Parsed with the client parse mode — only custom emoji entities are allowed here (Premium users only). */
    question: string;
    answers: (string | SendPollAnswer)[];
    /** Whether multiple options can be chosen as answer. */
    multipleChoice?: boolean;
    /** Send as a quiz (with wrong and correct answers) — requires `correctAnswers`. */
    quiz?: boolean;
    /** 0-based index(es) of the correct answer(s) in `answers`, for quizzes. */
    correctAnswers?: number | number[];
    /** Whether cast votes are publicly visible to all users (non-anonymous poll). */
    publicVoters?: boolean;
    /** Amount of time in seconds the poll will be active after creation, up to the `poll_close_period_max` server limit (currently 600). Mutually exclusive with `closeDate`. */
    closePeriod?: number;
    /** Point in time when the poll will be automatically closed. Mutually exclusive with `closePeriod`. */
    closeDate?: DateLike;
    /** Text shown when a user chooses an incorrect quiz answer or taps the lamp icon; 0-200 characters with at most 2 line feeds. Parsed with the client parse mode. */
    solution?: string;
    /** Formatting entities for `solution`. When provided, parsing is skipped. */
    solutionEntities?: Api.TypeMessageEntity[];
    /** Optional media attachment shown alongside the quiz solution explanation. */
    solutionMedia?: Api.TypeInputMedia;
    /** Optional media attachment displayed alongside the poll. */
    attachedMedia?: Api.TypeInputMedia;
    /** Whether users can add new answer options after the poll is created. */
    openAnswers?: boolean;
    /** Whether answer options are displayed in a randomized order to each user. */
    shuffleAnswers?: boolean;
    /** Whether vote results are hidden from all participants until the poll is closed. */
    hideResultsUntilClose?: boolean;
    /** If set, users cannot change their vote after casting it. */
    revotingDisabled?: boolean;
    /** Whether only subscribers can vote: a user may vote only while currently a member of the channel/supergroup. */
    subscribersOnly?: boolean;
    /** If set, only users from the specified ISO 3166-1 alpha-2 country codes may vote. */
    countriesIso2?: string[];
    /** Parse mode override for question/answers/solution. */
    parseMode?: any;
}

async function toPollText(client: TelegramClient, text: string, parseMode: SendPollParams["parseMode"]): Promise<Api.TextWithEntities> {
    const [parsed, entities] = await _parseMessageText(client, text, parseMode);
    return new Api.TextWithEntities({ text: parsed, entities });
}

async function toInputAnswer(
    client: TelegramClient,
    answer: string | SendPollAnswer,
    parseMode: SendPollParams["parseMode"]
): Promise<Api.InputPollAnswer> {
    const item: SendPollAnswer = typeof answer === "string" ? { text: answer } : answer;
    return new Api.InputPollAnswer({ text: await toPollText(client, item.text, parseMode), media: item.media });
}

function toSolution(client: TelegramClient, solution: string, { solutionEntities, parseMode }: SendPollParams) {
    return solutionEntities == undefined
        ? _parseMessageText(client, solution, parseMode)
        : _prepareText(client, solution, solutionEntities);
}

function toCorrectAnswers({ correctAnswers }: SendPollParams): number[] | undefined {
    if (correctAnswers == undefined) return undefined;
    return Array.isArray(correctAnswers) ? correctAnswers : [correctAnswers];
}

/** @hidden */
export async function sendPoll(
    client: TelegramClient,
    entity: EntityLike,
    poll: SendPollParams,
    params: Omit<SendFileInterface, "file" | "caption"> = {}
) {
    const [solution, solutionEntities] = poll.solution == undefined ? [] : await toSolution(client, poll.solution, poll);
    const correctAnswers = toCorrectAnswers(poll);
    const media = new Api.InputMediaPoll({
        poll: new Api.Poll({
            id: bigInt.zero,
            question: await toPollText(client, poll.question, poll.parseMode),
            answers: await Promise.all(poll.answers.map((answer) => toInputAnswer(client, answer, poll.parseMode))),
            multipleChoice: poll.multipleChoice,
            quiz: poll.quiz,
            publicVoters: poll.publicVoters,
            closePeriod: poll.closePeriod,
            closeDate: poll.closeDate,
            openAnswers: poll.openAnswers,
            shuffleAnswers: poll.shuffleAnswers,
            hideResultsUntilClose: poll.hideResultsUntilClose,
            revotingDisabled: poll.revotingDisabled,
            subscribersOnly: poll.subscribersOnly,
            countriesIso2: poll.countriesIso2,
            hash: bigInt.zero,
        }),
        correctAnswers,
        solution,
        solutionEntities,
        solutionMedia: poll.solutionMedia,
        attachedMedia: poll.attachedMedia,
    });
    return client.sendFile(entity, { ...params, file: media });
}

function pollIn(message: MessageIDLike | undefined): Api.Poll | undefined {
    const media = message instanceof Api.Message ? message.media : undefined;
    return media instanceof Api.MessageMediaPoll ? media.poll : undefined;
}

async function findPoll(client: TelegramClient, peer: Api.TypeInputPeer, message: MessageIDLike): Promise<Api.Poll> {
    const poll = pollIn(message) ?? pollIn((await getMessages(client, peer, { ids: messageIdOf(message) }))[0]);
    if (!poll) throw new Error("The message does not contain a poll");
    return poll;
}

async function toPollOptions(
    client: TelegramClient,
    peer: Api.TypeInputPeer,
    message: MessageIDLike,
    choices: (number | Buffer)[]
): Promise<Buffer[]> {
    if (!choices.every((choice) => typeof choice === "number")) return choices as Buffer[];
    const { answers } = await findPoll(client, peer, message);
    return choices.map((index) => {
        const answer = answers[index];
        if (!(answer instanceof Api.PollAnswer)) throw new Error(`Poll has no answer with index ${index}`);
        return answer.option;
    });
}

/** @hidden */
export async function vote(
    client: TelegramClient,
    entity: EntityLike,
    message: MessageIDLike,
    options: number | number[] | Buffer | Buffer[]
) {
    const peer = await client.getInputEntity(entity);
    const msgId = messageIdOf(message);
    const chosen = await toPollOptions(client, peer, message, Array.isArray(options) ? options : [options]);
    return client.invoke(new Api.messages.SendVote({ peer, msgId, options: chosen }));
}

/** @hidden */
export async function closePoll(
    client: TelegramClient,
    entity: EntityLike,
    message: MessageIDLike
): Promise<Api.Poll> {
    const peer = await client.getInputEntity(entity);
    const msgId = messageIdOf(message);
    const { id, question, answers, multipleChoice, quiz, publicVoters, hash } = await findPoll(client, peer, message);
    const closed = new Api.Poll({ id, closed: true, question, answers, multipleChoice, quiz, publicVoters, hash });
    const request = new Api.messages.EditMessage({ peer, id: msgId, media: new Api.InputMediaPoll({ poll: closed }) });
    const result = await client.invoke(request);
    const updates = "updates" in result ? result.updates : [];
    for (const update of updates) {
        if (update instanceof Api.UpdateMessagePoll && update.poll) return update.poll;
    }
    return findPoll(client, peer, msgId);
}
