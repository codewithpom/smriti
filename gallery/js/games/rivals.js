// Head to head: who is ahead between you and one other person.

const total = ([wins, losses, draws]) => wins + losses + draws;

// `record` is {here, all}, each [wins, losses, draws] from your side. This game's record wins over the overall one.
export function rivalLine(name, { here, all }) {
  if (!total(all)) return `First match against ${name}`;
  const thisGame = total(here) > 0;
  const [wins, losses, draws] = thisGame ? here : all;
  let line;
  if (wins > losses) line = `You lead ${name} ${wins}–${losses}`;
  else if (losses > wins) line = `${name} leads you ${losses}–${wins}`;
  else line = `Level with ${name}, ${wins}–${losses}`;
  if (draws) line += ` · ${draws} ${draws === 1 ? 'draw' : 'draws'}`;
  return thisGame ? line : `${line} in other games`;
}

// The people you have played most come first.
export function rankRivals(rows) {
  return [...rows].sort((a, b) => total(b.all) - total(a.all));
}
