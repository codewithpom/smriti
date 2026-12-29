// Links and message text for Near You. Pure, so it can be tested without a browser.
// Phones arrive from the server as 91XXXXXXXXXX.
export const callLink = (phone) => `tel:+${phone}`;
export const mapLink = (lat, lon) => `https://www.google.com/maps/search/?api=1&query=${lat}%2C${lon}`;
export const whatsappLink = (phone, text) => `https://wa.me/${phone}?text=${encodeURIComponent(text)}`;
export const localPhone = (phone) => String(phone).replace(/^91(?=\d{10}$)/, '').replace(/^(\d{5})(\d{5})$/, '$1 $2');
export const roundSpot = ({ lat, lon }) => ({ lat: Math.round(lat * 100) / 100, lon: Math.round(lon * 100) / 100 });

// spot: {lat, lon} from the phone's location, {area} when a place was typed, or null.
export function helpMessage(name, spot) {
  const text = `This is ${name}. My phone is not working and I need help. This is a borrowed phone, please call or reply on this number.`;
  if (spot?.area) return `${text} I am near ${spot.area}.`;
  if (spot) return `${text} I am here: ${mapLink(spot.lat, spot.lon)}`;
  return text;
}

// The credit the area data's licences ask for, as [text, link] pairs. Sources: pipeline/build_areas.py.
export const AREA_CREDIT = [
  ['India Post PIN directory (data.gov.in, GODL-India)', 'https://www.data.gov.in/'],
  ['© OpenStreetMap contributors (ODbL)', 'https://www.openstreetmap.org/copyright'],
  ['GeoNames (CC BY 4.0)', 'https://www.geonames.org'],
];
