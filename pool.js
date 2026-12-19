/**
 * Ordered async pool: run `worker(item, index)` over `items` with at most
 * `limit` calls in flight and return results in input order.
 * @template T, R
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
export async function mapPool(items, limit, worker) {
    const list = Array.isArray(items) ? items : [];
    const width = Math.max(1, Math.min(Math.floor(Number(limit) || 1), list.length || 1));
    const results = new Array(list.length);
    let next = 0;
    async function run() {
        while (true) {
            const index = next;
            next += 1;
            if (index >= list.length) {
                return;
            }
            results[index] = await worker(list[index], index);
        }
    }
    await Promise.all(Array.from({ length: width }, () => run()));
    return results;
}
