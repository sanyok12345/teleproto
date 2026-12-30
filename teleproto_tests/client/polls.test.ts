import { expect, test, vi } from "vitest";
import bigInt from "big-integer";
import { Api } from "../../teleproto";
import { answering, inputUser, message, messages, updates } from "./answering";

const chat = inputUser(9);
const text = (value: string) => new Api.TextWithEntities({ text: value, entities: [] });
const options = ["a", "b"].map((name) => Buffer.from(name));
const poll = new Api.Poll({
    id: bigInt(4), question: text("Which?"), hash: bigInt(1), answers: options.map((option) => new Api.PollAnswer({ text: text("?"), option })),
});
const asked = (id: number) => message(id, { media: new Api.MessageMediaPoll({ poll, results: new Api.PollResults({}) }) });

test("a vote names the answers by their index, or by their bytes", async () => {
    const { client, requests, names } = answering((request) => (request instanceof Api.messages.GetMessages ? messages(asked(7)) : updates()));
    await client.vote(chat, asked(7), 1);
    await client.vote(chat, 7, [0, 1]);
    await client.vote(chat, 7, options[0]);
    await client.vote(chat, asked(7), []);
    const votes = requests.filter((request) => request instanceof Api.messages.SendVote);
    expect(votes.map((request) => request.options)).toEqual([[options[1]], options, [options[0]], []]);
    expect(names().filter((name) => name === "messages.GetMessages")).toHaveLength(1);
    await expect(client.vote(chat, asked(7), 2)).rejects.toThrow("Poll has no answer with index 2");
});

test("closing a poll returns the poll of the update, or reads it again", async () => {
    const closed = new Api.Poll({ ...poll.originalArgs, closed: true });
    const update = new Api.UpdateMessagePoll({ pollId: poll.id, poll: closed, results: new Api.PollResults({}) });
    const reading = answering(() => updates([update]));
    expect(await reading.client.closePoll(chat, asked(7))).toBe(closed);
    expect(reading.requests[0].media.poll).toMatchObject({ id: poll.id, closed: true, answers: poll.answers });
    const silent = answering((request) => (request instanceof Api.messages.GetMessages ? messages(asked(7)) : updates()));
    expect(await silent.client.closePoll(chat, 7)).toBe(poll);
    expect(silent.names()).toEqual(["messages.GetMessages", "messages.EditMessage", "messages.GetMessages"]);
    const empty = answering(() => messages(message(7)));
    await expect(empty.client.closePoll(chat, 7)).rejects.toThrow("The message does not contain a poll");
});

test("a quiz is built from texts, indexes and its solution", async () => {
    const { client } = answering();
    const sendFile = vi.spyOn(client, "sendFile").mockResolvedValue(message(7));
    const answers = ["3", { text: "**4**", media: new Api.InputMediaEmpty() }];
    await client.sendPoll(chat, { question: "2 + 2 = ?", answers, quiz: true, correctAnswers: 1, solution: "__Count__" }, { silent: true });
    const [, params] = sendFile.mock.lastCall!;
    const media = params.file as Api.InputMediaPoll;
    expect([params.silent, media.correctAnswers, media.solution, media.solutionEntities?.[0].className]).toEqual([true, [1], "Count", "MessageEntityItalic"]);
    expect((media.poll as Api.Poll).answers.map(({ text, media }: any) => [text.text, media?.className])).toEqual([["3", undefined], ["4", "InputMediaEmpty"]]);
});
