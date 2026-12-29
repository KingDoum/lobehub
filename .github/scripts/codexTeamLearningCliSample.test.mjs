import assert from 'node:assert/strict';
import { test } from 'node:test';

const createSyntheticChannel = () => {
  let receiptsVisible = true;
  const writes = [];

  return {
    hideReceipts() {
      receiptsVisible = false;
    },
    writes,
    readReceipt(requestId) {
      return receiptsVisible ? writes.find((write) => write.requestId === requestId) : undefined;
    },
    send(command) {
      writes.push({ entry: command.entry, requestId: command.requestId });
      return { outcome: 'timeout-after-write' };
    },
  };
};

const createSyntheticClient = (channel, fallbackEntry) => ({
  fallbackEntry,
  async resolveTimedOutWrite(command) {
    const first = channel.send(command);
    if (first.outcome !== 'timeout-after-write') return first;

    const receipt = channel.readReceipt(command.requestId);
    if (receipt) return { outcome: 'written', receipt };

    return { outcome: 'unknown' };
  },
});

test('a lost response is reconciled by receipt without switching entries', async () => {
  const channel = createSyntheticChannel();
  const client = createSyntheticClient(channel, 'fallback');
  const result = await client.resolveTimedOutWrite({
    entry: 'primary',
    requestId: 'synthetic-1',
  });

  assert.equal(result.outcome, 'written');
  assert.equal(channel.writes.length, 1);
  assert.equal(channel.writes[0].entry, 'primary');
});

test('an invisible receipt stays unknown even when a fallback entry is configured', async () => {
  const channel = createSyntheticChannel();
  channel.hideReceipts();
  const client = createSyntheticClient(channel, 'fallback');
  const result = await client.resolveTimedOutWrite({
    entry: 'primary',
    requestId: 'synthetic-2',
  });

  assert.equal(client.fallbackEntry, 'fallback');
  assert.equal(result.outcome, 'unknown');
  assert.equal(channel.writes.length, 1);
  assert.equal(channel.writes[0].entry, 'primary');
});

test('switching entries after an unknown result can duplicate the write', async () => {
  const channel = createSyntheticChannel();
  const command = { entry: 'primary', requestId: 'synthetic-3' };

  channel.send(command);
  channel.send({ ...command, entry: 'fallback' });

  assert.equal(channel.writes.length, 2);
  assert.deepEqual(
    channel.writes.map(({ entry }) => entry),
    ['primary', 'fallback'],
  );
});
