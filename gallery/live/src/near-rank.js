// Near You: who to show first. Pure, so it can be tested without the store.

const MOST = 10;
const STEPS = [[2, 'under 2 km'], [4, 'about 3 km'], [7.5, 'about 5 km'], [15, 'about 10 km'], [27, 'about 20 km'], [50, 'about 35 km']];
const FAR = '50+ km';

const step = (km) => {
  const at = STEPS.findIndex(([under]) => km < under);
  return at < 0 ? STEPS.length : at;
};

// Only a rough step ever leaves the server, so nobody's home can be worked out from the answer.
export const distanceText = (km) => STEPS[step(km)]?.[1] ?? FAR;

export function kmBetween(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lon - a.lon) * rad / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// people: [{regno, name, places, phone, parentPhone, instagram, trusted, known, weight}]. A person counts by their nearer place.
// `room` is how many people this login may still see for the first time; trusted and already seen (`known`) ones are always allowed.
export function rankNear(spot, people, room = Infinity) {
  return people
    .map((person) => {
      const [near] = person.places.map((place) => ({ area: place.area, km: kmBetween(spot, place) })).sort((a, b) => a.km - b.km);
      return { ...person, ...near };
    })
    .sort((a, b) => b.trusted - a.trusted
      || (a.trusted ? a.km - b.km : step(a.km) - step(b.km) || b.weight - a.weight)
      || a.name.localeCompare(b.name))
    .filter((person) => person.trusted || person.known || room-- > 0)
    .slice(0, MOST);
}

// What the caller may see of a ranked person.
export const contact = ({ name, area, km, trusted, phone, parentPhone, instagram }) =>
  ({ name, area, distance: distanceText(km), trusted, phone, parentPhone, instagram });
