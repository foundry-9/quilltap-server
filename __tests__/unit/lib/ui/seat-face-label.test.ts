import { seatFaceLabel } from '@/lib/ui/salon/seat-face-label'

describe('seatFaceLabel', () => {
  it.each([
    ['an initial and a place', { pictured: false, position: 2, standing: '' }, 'P 2, Percival Quoin, expand sidebar'],
    ['a picture and a place', { pictured: true, position: 1, standing: '' }, '1, Percival Quoin, expand sidebar'],
    ['an initial alone, for a seat with no place', { pictured: false, position: null, standing: ' [absent]' }, 'P, Percival Quoin [absent], expand sidebar'],
    ['a picture alone', { pictured: true, position: null, standing: '' }, 'Percival Quoin, expand sidebar'],
  ])('begins with what the face shows: %s', (_what, face, label) => {
    expect(seatFaceLabel({ name: 'Percival Quoin', ...face })).toBe(label)
  })
})
