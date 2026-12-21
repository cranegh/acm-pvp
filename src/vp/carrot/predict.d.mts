// Narrow typed surface for the unmodified CF Compass / Carrot implementation.
export const MAX_RATING_LIMIT: number
export const MIN_RATING_LIMIT: number
export class Contestant {
  constructor(handle: string, points: number, penalty: number, rating: number)
  handle: string
  points: number
  penalty: number
  rating: number
  effectiveRating: number
  rank: number
  delta: number
}
export class RatingCalculator {
  constructor(contestants: Contestant[])
  calculate(calcPerformances?: boolean): void
  calculateDelta(contestant: Contestant, rating: number): number
  adjustment: number
}
