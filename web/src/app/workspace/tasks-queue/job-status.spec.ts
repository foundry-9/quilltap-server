import { jobStatusColor } from './job-status';

describe('jobStatusColor', () => {
  it.each([
    ['PROCESSING', 'qt-text-info'],
    ['PENDING', 'qt-text-warning'],
    ['FAILED', 'qt-text-destructive'],
    ['PAUSED', 'qt-text-warning'],
    ['HELD', 'qt-text-warning'],
  ])('gives %s the class %s', (status, colour) => {
    expect(jobStatusColor(status)).toBe(colour);
  });

  it('gives any other status the secondary colour', () => {
    expect(jobStatusColor('DEAD')).toBe('qt-text-secondary');
    expect(jobStatusColor('')).toBe('qt-text-secondary');
  });
});
