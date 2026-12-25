import { freemem, totalmem } from 'node:os'

export function memoryFloor(total: number): number {
  return Math.min(1_536 * 1024 ** 2, total * 0.1)
}

// Reduce optional work only. Never interrupt a running turn or checkpoint write.
export function lowHeadroom(available = freemem(), total = totalmem()): boolean {
  return total > 0 && available >= 0 && available < memoryFloor(total)
}
