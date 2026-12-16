import { freemem, totalmem } from 'node:os'

// Reduce optional work only. Never interrupt a running turn or checkpoint write.
export function lowHeadroom(available = freemem(), total = totalmem()): boolean {
  return total > 0 && available >= 0 && available < Math.min(1_536 * 1024 ** 2, total * 0.1)
}
