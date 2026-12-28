import { describe, it, expect, beforeEach } from 'vitest';
import { counter, gauge, histogram, flush, getBufferSnapshot, setSink, MemoryBufferSink, stopAutoFlush, startAutoFlush } from '../metrics';

describe('metrics', () => {
  beforeEach(() => {
    flush();
    stopAutoFlush();
  });

  it('counter / gauge / histogram record samples', () => {
    counter('test.counter', 1, { tag: 'a' });
    gauge('test.gauge', 0.5);
    histogram('test.hist', 100);
    const snap = getBufferSnapshot();
    expect(snap.length).toBe(3);
  });

  it('flush emits samples to the sink', () => {
    const sink = new MemoryBufferSink();
    setSink(sink);
    counter('flush.test', 42);
    flush();
    expect(sink.size()).toBe(1);
  });

  it('startAutoFlush triggers periodic flush', async () => {
    const sink = new MemoryBufferSink();
    setSink(sink);
    counter('autoflush.test', 1);
    startAutoFlush(50);
    await new Promise((r) => setTimeout(r, 100));
    expect(sink.size()).toBeGreaterThanOrEqual(1);
    stopAutoFlush();
  });

  it('drain empties the sink', () => {
    const sink = new MemoryBufferSink();
    setSink(sink);
    counter('drain.test', 1);
    flush();
    expect(sink.size()).toBe(1);
    const drained = sink.drain();
    expect(drained.length).toBe(1);
    expect(sink.size()).toBe(0);
  });

  it('caps buffer at MAX_BUFFER', () => {
    for (let i = 0; i < 11000; i++) counter('cap.test', i);
    expect(getBufferSnapshot().length).toBeLessThanOrEqual(10_000);
  });
});
