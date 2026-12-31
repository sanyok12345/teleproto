import Deferred from "../extensions/Deferred";
import { timers } from "../platform";
import { Api } from "../tl";
import { askPatiently } from "./askPatiently";
import { fromJsonValue } from "./jsonValues";
import type { TelegramClient } from "./TelegramClient";

const REFUSAL_PAUSE_S = 60;
const FRESH_MS = 20_000;
const SHORTEST_LIFE_S = 60;
const LONGEST_LIFE_S = 24 * 3600;
const EARLINESS = 0.2;

export type AppConfig = { [key: string]: unknown };

interface Question {
    readonly firstAnswer: Promise<void>;
    readonly answer: Promise<void>;
}

export class ServerSettings {
    isStarted = false;
    private isNewClient = false;
    private renewsSessions = false;
    private life = new AbortController();
    private questions: { config?: Question; appConfig?: Question } = {};
    private askedAt = -Infinity;
    private appConfigHash = 0;
    private cancelReload = () => {};

    constructor(private readonly client: TelegramClient) {}

    async start(isNewClient: boolean): Promise<void> {
        if (this.isStarted && this.client.connected) return;
        this.isNewClient = isNewClient;
        if (isNewClient) void this.findNearestDc();
        await this.askForConfig().firstAnswer;
        this.isStarted = true;
    }

    stop() {
        this.isStarted = this.renewsSessions = false;
        this.questions = {};
        this.cancelReload();
        this.life.abort();
        this.life = new AbortController();
    }

    async reload(): Promise<void> {
        if (!this.client._destroyed) await this.askForConfig().firstAnswer.catch(() => {});
    }

    async refresh(): Promise<void> {
        const isFresh = performance.now() - this.askedAt < FRESH_MS;
        if (this.questions.config || !isFresh) await this.reload();
    }

    async renewSessions(): Promise<void> {
        this.renewsSessions = true;
        await this.askForConfig().answer.catch(() => {});
    }

    accept(config: Api.Config) {
        const { client } = this;
        client._config = config;
        client._addresses.setOptions(config.dcOptions);
        const lifeS = Math.min(Math.max(config.expires - config.date, SHORTEST_LIFE_S), LONGEST_LIFE_S);
        this.reloadIn(lifeS * (1 - Math.random() * EARLINESS));
        this.askForAppConfig();
        if (!this.renewsSessions) return;
        this.renewsSessions = false;
        client._restartSessions();
    }

    askForAppConfig() {
        const { client, questions } = this;
        const mayBeBot = client._bot ?? !this.isNewClient;
        if (mayBeBot || questions.appConfig) return;
        const request = new Api.help.GetAppConfig({ hash: client._appConfig ? this.appConfigHash : 0 });
        questions.appConfig = this.ask(request, (answer) => this.acceptAppConfig(answer));
        questions.appConfig.answer
            .catch((error) => client._log.debug(`help.getAppConfig failed: ${error}`))
            .finally(() => delete questions.appConfig);
    }

    async appConfig(): Promise<AppConfig> {
        await this.questions.appConfig?.firstAnswer.catch(() => {});
        return this.client._appConfig ?? {};
    }

    private askForConfig(): Question {
        const { client, questions, life: { signal } } = this;
        if (questions.config) return questions.config;
        this.askedAt = performance.now();
        const question = this.ask(new Api.help.GetConfig(), (config) => client._setConfig(config));
        questions.config = question;
        question.answer
            .catch((error) => signal.aborted || this.configRefused(error))
            .finally(() => delete questions.config);
        return question;
    }

    private ask<R extends Api.AnyRequest>(request: R, accept: (answer: R["__response"]) => void): Question {
        const first = new Deferred<void>();
        const answer = askPatiently(this.client, request, this.life.signal, () => first.resolve()).then(accept);
        answer.then(first.resolve, first.reject);
        first.promise.catch(() => {});
        return { firstAnswer: first.promise, answer };
    }

    private configRefused(error: unknown) {
        if (this.client._sender?.userDisconnected) return;
        this.client._log.warn(`help.getConfig failed, retrying in ${REFUSAL_PAUSE_S}s: ${error}`);
        this.reloadIn(REFUSAL_PAUSE_S);
    }

    private reloadIn(seconds: number) {
        const { client } = this;
        this.cancelReload();
        if (client._destroyed || client._sender?.userDisconnected) return;
        this.cancelReload = timers.after(seconds * 1000, () => void this.reload(), false);
    }

    private acceptAppConfig(answer: Api.help.TypeAppConfig) {
        if (!(answer instanceof Api.help.AppConfig)) return;
        this.appConfigHash = answer.hash;
        this.client._appConfig = fromJsonValue(answer.config) as AppConfig;
    }

    private async findNearestDc() {
        const { client } = this;
        try {
            const { country, thisDc, nearestDc } = await client.invoke(new Api.help.GetNearestDc());
            client._log.debug(`Connected to dc ${thisDc} from ${country}, the nearest one is ${nearestDc}`);
        } catch (error) {
            client._log.debug(`help.getNearestDc failed: ${error}`);
        }
    }
}
