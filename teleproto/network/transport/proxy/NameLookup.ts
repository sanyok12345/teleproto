import { net } from "../../../platform";

const REFRESH_MS = 5 * 60_000;
const RETRY_MS = 60_000;

export class NameLookup {
    private name = "";
    private answer?: Promise<net.HostAddress[]>;
    private refreshing?: ReturnType<typeof setTimeout>;

    find(name: string): Promise<net.HostAddress[]> {
        if (name !== this.name) this.forget();
        this.name = name;
        return (this.answer ??= this.ask());
    }

    forget() {
        this.answer = undefined;
        clearTimeout(this.refreshing);
    }

    private ask(): Promise<net.HostAddress[]> {
        const answer = net.lookup(this.name);
        answer.then(
            () => this.answer === answer && this.refreshIn(REFRESH_MS),
            () => this.answer === answer && this.forget()
        );
        return answer;
    }

    private refreshIn(ms: number) {
        this.refreshing = setTimeout(() => void this.refresh(), ms);
        (this.refreshing as { unref?: () => void }).unref?.();
    }

    private async refresh() {
        const { answer } = this;
        const next = net.lookup(this.name);
        const isFound = await next.then(() => true, () => false);
        if (this.answer !== answer) return;
        if (isFound) this.answer = next;
        this.refreshIn(isFound ? REFRESH_MS : RETRY_MS);
    }
}
