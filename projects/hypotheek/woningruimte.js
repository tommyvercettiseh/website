const energyAllowance = {
  unknown: 0, G: 0, F: 0, E: 0, D: 5000, C: 5000, B: 10000, A: 10000,
  'A+': 20000, 'A++': 20000, 'A+++': 25000, 'A++++': 30000,
};

// Artikel 3a, tweede lid. Factor voor een hypotheek met aftrekbare rente.
const duoWeights = [
  [2, 1.05], [2.5, 1.10], [3, 1.15], [4, 1.20], [4.5, 1.25],
  [5.5, 1.30], [6, 1.35], [Infinity, 1.40],
];

const money = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const moneyCents = new Intl.NumberFormat('nl-NL', { style: 'currency', currency: 'EUR' });
const asPercent = new Intl.NumberFormat('nl-NL', { style: 'percent', minimumFractionDigits: 1 });
const asFactor = new Intl.NumberFormat('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const monthLabel = new Intl.DateTimeFormat('nl-NL', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dateLabel = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const amsterdamDate = new Intl.DateTimeFormat('nl-NL', {
  timeZone: 'Europe/Amsterdam', year: 'numeric', month: 'numeric', day: 'numeric',
});

const field = id => document.getElementById(id);
const show = (id, value) => { field(id).textContent = value; };

function readNumber(id, { min = 0, max = Infinity, integer = false, grouped = true } = {}) {
  const input = field(id);
  const text = input.value.trim().replace(/[\u00a0\u202f ]/g, '');
  if (!text) {
    input.removeAttribute('aria-invalid');
    return null;
  }

  let number = NaN;
  if (grouped && /^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(text)) {
    number = Number(text.replaceAll('.', '').replace(',', '.'));
  } else if (/^-?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(text)) {
    number = Number(text.replace(',', '.'));
  }

  const valid = Number.isFinite(number) && number >= min && number <= max && (!integer || Number.isInteger(number));
  if (valid) input.removeAttribute('aria-invalid');
  else input.setAttribute('aria-invalid', 'true');
  return valid ? number : NaN;
}

function monthlyPaymentFactor(annualRate, months) {
  const rate = annualRate / 1200;
  return rate ? rate / -Math.expm1(-months * Math.log1p(rate)) : 1 / months;
}

function duoPayment(mortgageRate) {
  const balance = readNumber('duo-balance');
  const months = readNumber('duo-months', { min: 1, integer: true });
  const duoRate = readNumber('duo-rate', { max: 100, grouped: false });
  const paid = readNumber('duo-paid');
  const statutory = readNumber('duo-statutory');

  if ([balance, months, duoRate, paid, statutory].some(Number.isNaN)) {
    return { error: 'Controleer je DUO-bedragen, rente en aflosmaanden.' };
  }

  const hasDebt = balance > 0 || paid > 0 || statutory > 0 || (balance === null && (months !== null || duoRate !== null));
  if (!hasDebt) return { weighted: 0 };

  if (!(statutory > 0) && (!(balance > 0) || months === null || duoRate === null)) {
    return { error: 'Vul de DUO-restschuld, aflosmaanden en rente in, of geef het wettelijke DUO-maandbedrag op.' };
  }

  const fullPayment = statutory > 0
    ? statutory
    : balance * monthlyPaymentFactor(duoRate, months);
  const base = Math.max(fullPayment, paid ?? 0);
  const factor = duoWeights.find(([upper]) => mortgageRate <= upper)[1];
  return { base, factor, weighted: base * factor, estimated: !(statutory > 0) && base === fullPayment };
}

function activeRules(year) {
  return year >= 2027 ? 2027 : 2026;
}

function mortgageByIncome(annual, mortgageRate, monthlyDebts, energy, single, year) {
  const rules = lendingRules[activeRules(year)];
  const minIncome = rules.rows[0][0];
  const maxIncome = rules.rows.at(-1)[0];
  if (annual < minIncome || annual > maxIncome) return null;

  const incomeRow = rules.rows[Math.floor((annual - minIncome) / 1000)];
  const rateColumn = Math.max(0, Math.min(11, Math.ceil((mortgageRate - 1.5) * 2)));
  const monthlyCapacity = Math.max(0, annual * incomeRow[rateColumn + 1] / 1200 - monthlyDebts);
  const base = monthlyCapacity / monthlyPaymentFactor(mortgageRate, 360);
  if (!base) return 0;
  return base + energyAllowance[energy] + (single && annual > minIncome ? rules.singleAllowance : 0);
}

function todayInAmsterdam() {
  const parts = Object.fromEntries(amsterdamDate.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day)));
}

function afterMonths(date, months) {
  const year = date.getUTCFullYear();
  const nextMonth = date.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, nextMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, nextMonth, Math.min(date.getUTCDate(), lastDay)));
}

function updatePlanner({ today, availableByYear, appraisal, own, reserved }) {
  const income = readNumber('net-income');
  const expenses = readNumber('net-expenses');
  const target = readNumber('target-price');
  const annualGrowth = readNumber('growth', { min: -99.9, max: 100, grouped: false });
  show('plan-start', 'Vanaf ' + dateLabel.format(today));
  show('plan-date', 'Verwachte koopmaand');
  field('plan-stats').hidden = true;

  if ([income, expenses, target, annualGrowth].some(Number.isNaN)) {
    show('plan-message', 'Controleer je bedragen en vul een prijsverandering tussen −99,9% en 100% in.');
    return;
  }
  if (income === null || expenses === null || !(target > 0) || annualGrowth === null) {
    show('plan-message', 'Vul je netto inkomsten, uitgaven en woningprijs in.');
    return;
  }

  const capacityToday = availableByYear(today.getUTCFullYear());
  if (capacityToday === null) {
    show('plan-message', 'Vul je hypotheekgegevens aan om een koopmaand te berekenen.');
    return;
  }

  const savingsPerMonth = income - expenses;
  const todayMortgage = Math.min(capacityToday, appraisal ?? target, target);
  const todayShortfall = Math.max(0, target + reserved - todayMortgage - own);
  show('plan-saved-month', money.format(savingsPerMonth));
  show('plan-gap', money.format(todayShortfall));
  field('plan-stats').hidden = false;

  let affordable = null;
  for (let months = 0; months <= 120; months += 1) {
    const date = afterMonths(today, months);
    const capacity = availableByYear(date.getUTCFullYear());
    if (capacity === null) continue;
    const growth = (1 + annualGrowth / 100) ** (months / 12);
    const price = target * growth;
    const maximumLoan = Math.min(capacity, appraisal === null ? price : appraisal * growth, price);
    const savings = own + savingsPerMonth * months;
    if (savings >= price + reserved - maximumLoan) {
      affordable = { months, date, price, savings };
      break;
    }
  }

  field('plan-future-price-row').hidden = !affordable;
  field('plan-future-savings-row').hidden = !affordable;
  if (!affordable) {
    show('plan-date', 'Buiten bereik in dit scenario');
    show('plan-message', 'Met deze aannames komt de woning de komende 10 jaar niet binnen je budget.');
    return;
  }

  const { months, date, price, savings } = affordable;
  show('plan-date', months === 0 ? 'Vandaag binnen bereik' : monthLabel.format(date));
  show('plan-message', months === 0 ? 'Je eigen geld en hypotheekruimte dekken de prijs en je reserveringen.'
    : months === 1 ? 'Over 1 maand past de woning binnen je budget.'
    : 'Over ' + months + ' maanden past de woning binnen je budget.');
  show('plan-future-price', money.format(price));
  show('plan-future-savings', money.format(savings));
}

function calculate() {
  const today = todayInAmsterdam();
  const year = activeRules(today.getUTCFullYear());
  const salary = readNumber('salary');
  const debt = readNumber('debt') ?? 0;
  const own = readNumber('own') ?? 0;
  const reserved = (readNumber('reno') ?? 0) + (readNumber('costs') ?? 0);
  const appraisal = readNumber('appraisal');
  const rate = Number(field('rate').value);
  const annual = salary * 12 * (field('holiday').checked ? 1.08 : 1);
  const energy = field('energy').value;
  const isSingle = field('single').checked;
  const duo = duoPayment(rate);
  const validAmounts = salary > 0 && ![debt, own, reserved, appraisal].some(Number.isNaN) && appraisal !== 0;
  const availableByYear = (targetYear, targetEnergy = energy) => validAmounts && !duo.error
    ? mortgageByIncome(annual, rate, debt + duo.weighted, targetEnergy, isSingle, targetYear)
    : null;
  const incomeLoan = availableByYear(year);
  const loan = incomeLoan === null ? null : Math.min(incomeLoan, appraisal ?? Infinity);

  show('rate-value', asPercent.format(rate / 100));
  show('norm-year', 'Leennormen ' + year);
  field('norm-source').href = lendingRules[year].source;
  show('budget', loan === null ? '€ —' : money.format(Math.max(0, loan + own - reserved)));
  show('loan', loan === null ? '€ —' : money.format(loan));
  show('monthly', loan === null ? '€ —' : money.format(loan * monthlyPaymentFactor(rate, 360)));
  field('energy-result').hidden = energy === 'unknown' || loan === null;
  if (!field('energy-result').hidden) {
    const loanWithoutExtra = Math.min(availableByYear(year, 'unknown'), appraisal ?? Infinity);
    const extra = Math.round(loan - loanWithoutExtra);
    const allowance = energyAllowance[energy];
    show('energy-label', 'Label ' + energy);
    show('energy-extra', extra > 0 ? '+ ' + money.format(extra) + ' leenruimte' : 'Geen extra leenruimte');
    field('energy-limit').hidden = extra >= allowance;
    show('energy-limit', 'De leennorm biedt voor dit label tot ' + money.format(allowance) + ' extra.');
  }
  show('budget-note', loan !== null && loan < incomeLoan
    ? 'De taxatiewaarde begrenst je hypotheek. Ingevulde reserveringen zijn van je zoekbudget afgetrokken.'
    : 'Inclusief eigen inleg, na ingevulde reserveringen.');

  field('duo-result').hidden = !duo.base;
  if (duo.base) {
    show('duo-base-label', duo.estimated ? 'Geschat DUO-maandbedrag voor toetsing' : 'DUO-maandbedrag vóór weging');
    show('duo-base', moneyCents.format(duo.base));
    show('duo-factor', '× ' + asFactor.format(duo.factor));
    show('duo-weighted', moneyCents.format(duo.weighted));
  }

  let error = duo.error ?? '';
  if (!error && !validAmounts) error = 'Vul een geldig salaris in en controleer je bedragen.';
  if (!error && loan === null) {
    const rows = lendingRules[year].rows;
    error = 'De gebruikte inkomenstabel loopt van ' + money.format(rows[0][0]) + ' tot ' + money.format(rows.at(-1)[0]) + ' bruto per jaar.';
  }
  field('error').hidden = !error;
  show('error', error);
  updatePlanner({ today, availableByYear, appraisal, own, reserved });
}

document.querySelectorAll('input, select').forEach(input => input.addEventListener('input', calculate));
calculate();
