// The machine list as a CSV file (administrators: the button is in the account menu).
import { downloadText } from './util.js';
import { toast } from './ui.js';
import { toCsv, safeFileName } from '../modules/csv.js';
import { todayStockholm } from '../modules/calendar-range.js';

const COLUMNS = [{ label: 'Nummer', key: 'number' }, { label: 'Namn', key: 'name' }, { label: 'Modell', key: 'model_name' }, { label: 'Serienummer', key: 'serial' },
  { label: 'Ordernummer', key: 'order_number' }, { label: 'Status', get: (m) => (m.availability ? m.availability.state : '') }, { label: 'Dagar kvar', get: (m) => (m.availability ? m.availability.days_remaining : '') },
  { label: 'Tillbehör', get: (m) => (m.accessories || []).join(', ') }, { label: 'Verkstad', key: 'workshop_name' }, { label: 'Anteckningar', key: 'notes' }];

export async function exportFleet(api) {
  const machines = await api.machines.list();
  downloadText(safeFileName('flotta-' + todayStockholm() + '.csv'), toCsv(machines, COLUMNS));
  toast('Exporterade ' + machines.length + ' maskiner');
}
