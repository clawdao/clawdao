import { describe, it, expect, beforeEach } from 'vitest';
import { captureException, captureMessage, getAggregates, clearAggregates, setErrorReporter, ConsoleErrorReporter, type ErrorRecord } from '../tracking';

describe('errorTracking', () => {
  beforeEach(() => clearAggregates());

  it('captures an exception with a unique id', () => {
    const id = captureException(new Error('boom'));
    expect(id).toMatch(/^err-/);
    expect(getAggregates().length).toBe(1);
  });

  it('aggregates repeated exceptions (bump count)', () => {
    captureException(new Error('same'));
    captureException(new Error('same'));
    captureException(new Error('same'));
    const all = getAggregates();
    expect(all.length).toBe(1);
    expect(all[0].count).toBe(3);
  });

  it('different exceptions are separate aggregates', () => {
    captureException(new Error('a'));
    captureException(new Error('b'));
    expect(getAggregates().length).toBe(2);
  });

  it('captures messages with level', () => {
    captureMessage('hello', 'warn');
    captureMessage('hello', 'warn');
    const all = getAggregates();
    expect(all.length).toBe(1);
    expect(all[0].level).toBe('warn');
    expect(all[0].count).toBe(2);
  });

  it('includes context tags in the aggregate key', () => {
    captureException(new Error('x'), { tags: { component: 'a' } });
    captureException(new Error('x'), { tags: { component: 'b' } });
    expect(getAggregates().length).toBe(2);
  });

  it('reporter receives the report', () => {
    const received: ErrorRecord[][] = [];
    setErrorReporter({ report: (r) => received.push(r) });
    captureException(new Error('test'));
    expect(received.length).toBe(1);
  });

  it('captures stack traces', () => {
    const err = new Error('with stack');
    captureException(err);
    expect(getAggregates()[0].stack).toBeDefined();
  });
});
