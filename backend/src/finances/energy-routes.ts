// HTTP surface of the meter readings, mounted under /api/finances.
import express, { Router } from 'express';
import * as energy from './energy';
import { getContract } from './contracts';
import { isIsoDate, parseCents } from './money';
import { fail, id, makeHandler } from './http';

const handler = makeHandler('Finances/énergie : erreur inattendue', 'Erreur sur les relevés : ');

/** An index or a kWh figure: positive, decimals allowed, empty means unknown. */
export const measure = (v: unknown, field: string): number | null => {
  // Spaces (regular or non-breaking) group thousands: « 10 600 » is 10600, never 10.
  const s = String(v ?? '').replace(/\s/g, '').replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) fail(`Valeur invalide pour « ${field} », par exemple 10600 ou 10600,5.`);
  if (n < 0) fail(`« ${field} » ne peut pas être négatif : un compteur ne recule pas.`);
  return n;
};

function readingInput(body: Record<string, unknown>): energy.ReadingInput {
  const contractId = id(body['contractId'], 'contrat');
  const contract = getContract(contractId);
  if (!contract) fail('Contrat introuvable.');
  if (contract!.kind !== 'energie') fail('Les relevés ne concernent que les contrats d’énergie.');

  const date = String(body['date'] ?? '').trim();
  if (!isIsoDate(date)) fail('Date de relevé invalide : attendu AAAA-MM-JJ.');

  const input: energy.ReadingInput = {
    contractId, date,
    indexTotal: measure(body['indexTotal'], 'index'),
    indexHp: measure(body['indexHp'], 'index heures pleines'),
    indexHc: measure(body['indexHc'], 'index heures creuses'),
    kwh: measure(body['kwh'], 'consommation'),
    kwhHp: measure(body['kwhHp'], 'consommation heures pleines'),
    kwhHc: measure(body['kwhHc'], 'consommation heures creuses'),
    cost: null,
    notes: String(body['notes'] ?? '').trim().slice(0, 500),
  };

  const rawCost = String(body['cost'] ?? '').trim();
  if (rawCost) {
    const cents = parseCents(rawCost);
    if (cents === null) fail('Montant invalide, par exemple 120,45.');
    input.cost = Math.abs(cents as number);
  }

  // A reading that carries no figure at all measures nothing and would only add
  // a hole in the history.
  const hasFigure = [input.indexTotal, input.indexHp, input.indexHc, input.kwh, input.kwhHp, input.kwhHc]
    .some((v) => v !== null);
  if (!hasFigure) fail('Renseignez au moins un index ou une consommation.');

  return input;
}

export function energyRouter(): Router {
  const r = express.Router();

  r.get('/readings', handler((req, res) => {
    const contractId = id(req.query['contractId'], 'contrat');
    res.json({
      readings: energy.listReadings(contractId),
      periods: energy.periods(contractId),
      summary: energy.summary(contractId),
    });
  }));

  r.post('/readings', handler((req, res) => {
    res.status(201).json({ reading: energy.createReading(readingInput(req.body || {})) });
  }));

  r.put('/readings/:id', handler((req, res) => {
    const reading = energy.updateReading(id(req.params['id'], 'relevé'), readingInput(req.body || {}));
    if (!reading) { res.status(404).json({ error: 'Relevé introuvable.' }); return; }
    res.json({ reading });
  }));

  r.delete('/readings/:id', handler((req, res) => {
    const readingId = id(req.params['id'], 'relevé');
    const reading = energy.getReading(readingId);
    if (!reading) { res.status(404).json({ error: 'Relevé introuvable.' }); return; }
    energy.deleteReading(readingId);
    res.json({ readings: energy.listReadings(reading.contractId), periods: energy.periods(reading.contractId) });
  }));

  return r;
}
