// Throwaway: proves a failing integration suite turns CI red (S14.P1). Never merged.
describe('CI proof', () => {
  it('fails on purpose', () => {
    expect(1).toBe(2)
  })
})
