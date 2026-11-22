const MAX_SECONDS_PER_DAY = 86_400;

export function parseDuration(value: string): number {
  const input = value.trim();
  const clock = /^(\d+):([0-5]\d)$/.exec(input);
  let seconds: bigint;

  if (clock) {
    if (clock[1].length > 12) throw new Error('Duration is too large.');
    seconds = BigInt(clock[1]) * 3600n + BigInt(clock[2]) * 60n;
  } else {
    const decimal = /^(\d+)(?:\.(\d+))?$/.exec(input);
    if (!decimal) throw new Error('Enter a duration as h:mm or decimal hours.');
    const fraction = decimal[2] ?? '';
    if (fraction.length > 12 || decimal[1].length > 12) {
      throw new Error('Duration is too precise or too large.');
    }
    const denominator = 10n ** BigInt(fraction.length);
    const numerator = (BigInt(decimal[1]) * denominator + BigInt(fraction || '0')) * 3600n;
    if (numerator % denominator !== 0n) {
      throw new Error('Duration must resolve to whole seconds.');
    }
    seconds = numerator / denominator;
  }

  if (seconds < 1n || seconds > BigInt(MAX_SECONDS_PER_DAY)) {
    throw new Error('Duration must be between one second and 24 hours.');
  }
  return Number(seconds);
}

export function intervalsOverlap(
  first: { start: Date; end: Date },
  second: { start: Date; end: Date },
): boolean {
  const firstStart = first.start.getTime();
  const firstEnd = first.end.getTime();
  const secondStart = second.start.getTime();
  const secondEnd = second.end.getTime();
  if (![firstStart, firstEnd, secondStart, secondEnd].every(Number.isFinite) ||
      firstStart >= firstEnd || secondStart >= secondEnd) {
    throw new Error('Intervals must have valid start and end times.');
  }
  return firstStart < secondEnd && secondStart < firstEnd;
}
