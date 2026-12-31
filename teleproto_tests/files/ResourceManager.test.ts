import { expect, test } from "vitest";
import { ResourceManager } from "../../teleproto/client/files/balance/ResourceManager";
import { ResourceState } from "../../teleproto/client/files/balance/ResourceState";

test("a transfer larger than the whole window goes on one request at a time", async () => {
    const manager = new ResourceManager(64, "baseline");
    const consumers = [1, 2].map(() => ({ resource: new ResourceState(512), onResources: () => {} }));
    for (const consumer of consumers) {
        consumer.resource.updateEstimatedLimit(1024);
        manager.register(consumer, 1);
    }
    await undefined;
    await undefined;
    expect(consumers.map(({ resource }) => resource.unused)).toEqual([0, 512]);
});

test("an older transfer keeps its share of the window when newer ones start", async () => {
    const manager = new ResourceManager(8, "baseline");
    const join = () => {
        const resource = new ResourceState(1);
        resource.updateEstimatedLimit(100);
        manager.register({ resource, onResources: () => {} }, 1);
        return resource;
    };
    const active: ResourceState[] = [];
    const shares: number[][] = [];
    for (let count = 0; count < 3; count++) {
        active.push(join());
        for (let round = 0; round < 8; round++) {
            await undefined;
            await undefined;
            for (const resource of active.filter(({ activeLimit }) => activeLimit > 0)) {
                resource.startUse(1);
                resource.stopUse(1);
            }
            manager.update();
        }
        await undefined;
        await undefined;
        shares.push(active.map(({ activeLimit }) => activeLimit));
    }
    expect(shares).toEqual([[8], [4, 4], [2, 3, 3]]);
});
