export function untilAborted<T>(promise: PromiseLike<T> | T, signal?: AbortSignal): Promise<T> {
    if (!signal) return Promise.resolve(promise);
    return new Promise<T>((resolve, reject) => {
        const aborted = () => reject(signal.reason);
        if (signal.aborted) aborted();
        else signal.addEventListener("abort", aborted, { once: true });
        Promise.resolve(promise).then(
            (value) => {
                signal.removeEventListener("abort", aborted);
                resolve(value);
            },
            (error) => {
                signal.removeEventListener("abort", aborted);
                reject(error);
            }
        );
    });
}
