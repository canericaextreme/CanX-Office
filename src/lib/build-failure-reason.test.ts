import { describe, it, expect } from 'vitest';
import { buildFailureReason } from './build-failure-reason';

const jobs = (...steps: [string, string][]) => ({ jobs: [{ conclusion: 'failure', steps: steps.map(([name, conclusion]) => ({ name, conclusion })) }] });

describe('buildFailureReason', () => {
  it('names a builder that ran out of steps or budget in plain words', () => {
    const text = buildFailureReason(jobs(['Install locked dependencies', 'success'], ['Implement requested change', 'failure'], ['Verify candidate', 'skipped']));
    expect(text).toContain('Stopped at "Implement requested change"');
    expect(text).toContain('Split the request');
  });
  it('separates failed tests from a builder that gave up', () => {
    expect(buildFailureReason(jobs(['Implement requested change', 'success'], ['Verify candidate', 'failure']))).toContain('tests or build failed');
  });
  it('reports a run with no code change from the second job', () => {
    const body = { jobs: [{ conclusion: 'success', steps: [{ name: 'Verify candidate', conclusion: 'success' }] }, { conclusion: 'failure', steps: [{ name: 'Open draft change', conclusion: 'failure' }] }] };
    expect(buildFailureReason(body)).toContain('no usable code change');
    expect(buildFailureReason(jobs(['Open change for the merge robot', 'failure']))).toContain('nothing was sent to the merge robot');
  });
  it('names an unknown step without guessing a reason', () => {
    expect(buildFailureReason(jobs(['Something new', 'failure']))).toBe(' Stopped at "Something new".');
  });
  it('returns nothing for unreadable or passing runs', () => {
    expect(buildFailureReason(null)).toBe('');
    expect(buildFailureReason({ jobs: 'x' })).toBe('');
    expect(buildFailureReason(jobs(['Verify candidate', 'success']))).toBe('');
  });
  // Real step times: Claude build 26 (refused key) and Codex build 53 (runner set-up) never started work.
  it('says a builder stopped at set-up instead of blaming the request size', () => {
    const at = (started_at: string, completed_at: string) => ({ jobs: [{ steps: [{ name: 'Implement requested change', conclusion: 'failure', started_at, completed_at }] }] });
    const quick = buildFailureReason(at('2026-11-05T03:27:06Z', '2026-11-05T03:27:08Z'));
    expect(quick).toContain('before useful work');
    expect(quick).toContain('not proven');
    expect(quick).not.toContain('Split the request');
    expect(buildFailureReason(at('2026-11-01T19:18:54Z', '2026-11-01T19:22:39Z'))).toContain('Split the request');
  });
});
