/**
 * Every table on the site. All of it is invented: the bikes, the clubs, the
 * towns and the internet providers do not exist.
 *
 * Cells are written the way the page shows them, units included, because
 * the unit helps the model read the column.
 */
import type { TableInput } from "practical-data";

/** A table with the id that its element and its judgment share. */
export type SiteTable = TableInput & { readonly id: string; readonly title: string };

export const bikes: SiteTable = {
  id: "bikes",
  title: "Eight commuter e-bikes compared",
  headers: ["Bike", "Price", "Range", "Weight", "Charge time", "Torque", "Warranty", "Our score"],
  rows: [
    ["Pellam City Plus", "$3,200", "120 km", "21.8 kg", "3.5 h", "85 Nm", "5 yr", "9.1"],
    ["Halden Commute 3", "$2,450", "95 km", "23.5 kg", "4.5 h", "65 Nm", "3 yr", "8.6"],
    ["Quillon Duo", "$3,650", "140 km", "29.8 kg", "7.0 h", "95 Nm", "4 yr", "8.4"],
    ["Vosstarn Ferry", "$2,890", "110 km", "27.4 kg", "5.0 h", "90 Nm", "3 yr", "8.2"],
    ["Kelder Lane", "$2,150", "85 km", "22.9 kg", "4.0 h", "60 Nm", "2 yr", "7.9"],
    ["Orrin Step", "$1,790", "70 km", "25.1 kg", "6.0 h", "50 Nm", "2 yr", "7.4"],
    ["Tessel Fold", "$1,980", "55 km", "17.2 kg", "3.0 h", "45 Nm", "2 yr", "7.1"],
    ["Brindlewick One", "$1,290", "45 km", "19.6 kg", "5.5 h", "40 Nm", "1 yr", "6.3"],
  ],
};

export const ownership: SiteTable = {
  id: "ownership",
  title: "What the first year cost us",
  headers: ["Bike", "Servicing", "Tyres and brake pads", "Electricity", "Days off the road", "Spare parts"],
  rows: [
    ["Pellam City Plus", "$90", "$64", "$11", "0", "Excellent"],
    ["Halden Commute 3", "$120", "$58", "$13", "2", "Good"],
    ["Quillon Duo", "$185", "$96", "$19", "6", "Fair"],
    ["Vosstarn Ferry", "$140", "$88", "$17", "3", "Good"],
    ["Kelder Lane", "$110", "$52", "$12", "1", "Good"],
    ["Orrin Step", "$160", "$61", "$14", "9", "Poor"],
    ["Tessel Fold", "$95", "$47", "$8", "4", "Fair"],
    ["Brindlewick One", "$210", "$70", "$9", "14", "Poor"],
  ],
};

/** The mean of each column of `ownership`. Spare parts are graded in words, so that cell is empty. */
export const ownershipAverage: SiteTable["rows"][number] = ["Average of the eight", "$139", "$67", "$13", "4.9", ""];

export const league: SiteTable = {
  id: "league",
  title: "Tidewater League, after 14 rounds",
  headers: ["Club", "Played", "Won", "Drawn", "Lost", "Goals for", "Goals against", "Points"],
  rows: [
    ["Saltby Rovers", "14", "10", "2", "2", "31", "12", "32"],
    ["Port Ellery", "14", "9", "3", "2", "27", "14", "30"],
    ["Marrow Bay Athletic", "14", "8", "2", "4", "24", "17", "26"],
    ["Cinderford Town", "14", "6", "5", "3", "22", "18", "23"],
    ["Hollin Green", "14", "5", "4", "5", "19", "20", "19"],
    ["Wexcombe United", "14", "4", "3", "7", "15", "23", "15"],
    ["Farrow Vale", "14", "2", "4", "8", "12", "26", "10"],
    ["Quay Street Wanderers", "14", "1", "3", "10", "9", "29", "6"],
  ],
};

const forecast = (id: string, title: string, rows: SiteTable["rows"]): SiteTable => ({
  id,
  title,
  headers: ["Day", "High", "Low", "Rain", "Wind"],
  rows,
});

export const coast = forecast("coast", "Saltby, on the coast", [
  ["Monday", "9°C", "4°C", "12 mm", "38 km/h"],
  ["Tuesday", "8°C", "3°C", "4 mm", "44 km/h"],
  ["Wednesday", "11°C", "6°C", "0 mm", "21 km/h"],
  ["Thursday", "12°C", "7°C", "1 mm", "17 km/h"],
  ["Friday", "10°C", "5°C", "19 mm", "52 km/h"],
]);

export const uplands = forecast("uplands", "Hollin Green, in the uplands", [
  ["Monday", "4°C", "-2°C", "6 mm", "24 km/h"],
  ["Tuesday", "3°C", "-4°C", "0 mm", "19 km/h"],
  ["Wednesday", "6°C", "-1°C", "0 mm", "11 km/h"],
  ["Thursday", "7°C", "1°C", "3 mm", "14 km/h"],
  ["Friday", "5°C", "0°C", "27 mm", "33 km/h"],
]);

export const broadband: SiteTable = {
  id: "broadband",
  title: "Home broadband in the Tidewater area",
  headers: ["Plan", "Monthly price", "Download", "Upload", "Contract", "Setup fee", "Outages last year"],
  rows: [
    ["Lanternwire Basic", "$29", "80 Mbps", "10 Mbps", "12 months", "$0", "7"],
    ["Lanternwire Full", "$49", "500 Mbps", "50 Mbps", "12 months", "$0", "7"],
    ["Coppergate Home", "$35", "150 Mbps", "20 Mbps", "24 months", "$60", "11"],
    ["Coppergate Gigabit", "$72", "1,000 Mbps", "100 Mbps", "24 months", "$60", "9"],
    ["Northquay Fibre", "$58", "900 Mbps", "900 Mbps", "1 month", "$120", "2"],
    ["Hillside Co-op", "$41", "300 Mbps", "300 Mbps", "1 month", "$45", "3"],
  ],
};

export const jackets: SiteTable = {
  id: "jackets",
  title: "Six rain jackets for riding",
  headers: ["Jacket", "Price", "Weight", "Waterproofing", "Breathability", "Packed size"],
  rows: [
    ["Halden Shell", "$180", "310 g", "20,000 mm", "18,000 g/m²", "1.4 L"],
    ["Orrin Drizzle", "$65", "420 g", "5,000 mm", "3,000 g/m²", "2.6 L"],
    ["Pellam Stormline", "$260", "280 g", "28,000 mm", "25,000 g/m²", "1.1 L"],
    ["Kelder Packable", "$95", "190 g", "10,000 mm", "8,000 g/m²", "0.6 L"],
    ["Vosstarn Harbour", "$140", "540 g", "15,000 mm", "6,000 g/m²", "3.2 L"],
    ["Tessel Featherweight", "$120", "150 g", "8,000 mm", "12,000 g/m²", "0.5 L"],
  ],
};
