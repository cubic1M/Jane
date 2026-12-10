// Draws the made-up business bills the bill check is tested with (src/lib/bills/fixtures/).
// Usage: node scripts/make-bill-fixtures.mjs [--check]
//   no flag: writes each bill as bill.pdf, answer.json (what a Claude stub returns for it) and
//            expected.json (what the checks must conclude)
//   --check: writes nothing; exits 1 when a committed file differs (src/lib/bills/fixtures.test.ts)
//
// Every business, address, number and company is invented, and there are no logos: the layouts only
// follow the shapes found in the providers' published samples (the shared notes' bill-check/
// sample-bills.md). No random ids: the same run writes the same bytes. Text is drawn as separate
// runs (a label and its amount are two runs), some pages draw the amounts before the labels so the
// text layer is not in reading order, and one line breaks across a page: that is what a real
// bill's text layer does, and what the quote check has to survive.
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "lib", "bills", "fixtures");
const TODAY = "2026-12-09";

const cents = (n) => Math.round(n * 100);
function dollars(c, style, sign = true) {
  const abs = Math.abs(c);
  const body = `${Math.floor(abs / 100).toLocaleString("en-US")}.${String(abs % 100).padStart(2, "0")}`;
  if (c >= 0) return `$${body}`;
  if (!sign) return `$${body}`;
  if (style === "parens") return `($${body})`;
  if (style === "cr") return `$${body} CR`;
  return `-$${body}`;
}
const signed = (c) =>
  `${c < 0 ? "-" : ""}${Math.floor(Math.abs(c) / 100)}.${String(Math.abs(c) % 100).padStart(2, "0")}`;

// ---------------------------------------------------------------------------------------------
// Drawing

const LEFT = 54;
const RIGHT = 558;
const ROW = 15;

function newDoc(title) {
  const doc = new PDFDocument({
    size: "LETTER",
    margin: 0,
    compress: false,
    bufferPages: true,
    info: {
      Title: title,
      Author: "Made-up fixture",
      Creator: "make-bill-fixtures",
      CreationDate: new Date(Date.UTC(2026, 10, 12)),
      ModDate: new Date(Date.UTC(2026, 10, 12)),
    },
  });
  const chunks = [];
  doc.on("data", (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));
  return { doc, done };
}
const run = (doc, text, x, y, opts = {}) => doc.text(text, x, y, { lineBreak: false, ...opts });

// A page's items drawn top to bottom. `layout` says where the columns sit; `amountsFirst` draws every
// amount before any label, so the text layer's order is not the page's reading order.
function drawPage(doc, spec, page, pageNo, pageCount, answer, state) {
  if (pageNo > 1) doc.addPage();
  doc.font("Helvetica").fontSize(10);
  let y = 40;
  if (spec.headerEveryPage || pageNo === 1) {
    run(doc, `Page ${pageNo} of ${pageCount}`, LEFT, y);
    run(doc, `Issue date: ${spec.billDateText}`, 200, y);
    run(doc, `Account number: ${spec.account}`, 380, y);
    y += 22;
  }
  doc.font("Helvetica-Bold").fontSize(13);
  run(doc, page.title, LEFT, y);
  doc.font("Helvetica").fontSize(10);
  y += 26;

  const rows = [];
  for (const item of page.items) {
    if (item.h !== undefined) {
      doc.font("Helvetica-Bold");
      run(doc, item.h, LEFT, y);
      doc.font("Helvetica");
      state.heading = item.h;
      y += ROW + 3;
    } else if (item.t !== undefined) {
      run(doc, item.t, LEFT, y);
      if (item.note) {
        answer.notes.push({
          page: pageNo,
          quote: item.t,
          kind: item.note.kind,
          date: item.note.date ?? "",
          // Rows are added to the answer after the page is drawn: count the ones drawn so far.
          line_index: item.note.onLast ? answer.lines.length + rows.length - 1 : -1,
        });
      }
      y += ROW;
    } else if (item.cont !== undefined) {
      // The rest of a label that began at the foot of the previous page.
      run(doc, item.cont, LEFT + 12, y);
      y += ROW;
    } else if (item.gap) {
      y += item.gap;
    } else if (item.r) {
      item.r.heading = state.heading;
      rows.push({ item: item.r, y });
      y += item.r.stacked ? ROW * 2 : ROW;
    } else if (item.stub) {
      run(doc, item.stub.label, LEFT, y);
      run(doc, item.stub.value, RIGHT - 120, y, { width: 120, align: "right", lineBreak: false });
      y += ROW;
    }
  }
  // Rows are drawn together so the column order can differ from the reading order.
  const columns = spec.columns ?? "two";
  const drawAmounts = () => {
    for (const { item, y: ry } of rows) {
      run(doc, item.shown, RIGHT - 90, item.stacked ? ry + ROW : ry, {
        width: 90,
        align: "right",
      });
      if (columns === "table4") {
        run(doc, item.qty ?? "", 330, ry);
        run(doc, item.unit ?? "", 400, ry, { width: 60, align: "right" });
      } else if (columns === "three") {
        run(doc, item.per ?? "", 300, ry);
      }
    }
  };
  const drawLabels = () => {
    for (const { item, y: ry } of rows) run(doc, item.label, LEFT, ry);
  };
  if (spec.amountsFirst) {
    drawAmounts();
    drawLabels();
  } else {
    drawLabels();
    drawAmounts();
  }
  // The reader's lines, in reading order.
  for (const { item } of rows) {
    answer.lines.push({
      page: pageNo,
      section_heading: item.heading ?? state.heading ?? "",
      description: item.d,
      quote: [
        item.wrapFirst ? `${item.numbered}. ${item.d}` : item.label,
        item.qty,
        item.unit,
        item.per,
        item.shown,
      ]
        .filter(Boolean)
        .join(" "),
      amount: signed(item.c),
      is_subtotal: item.sub === true,
      period_start: item.pStart ?? "",
      period_end: item.pEnd ?? "",
      service_index: item.svc ?? -1,
    });
  }
}

function build(spec) {
  const answer = {
    is_bill: true,
    header: {
      vendor_name: spec.vendor,
      account_number: spec.account,
      invoice_number: spec.invoice ?? "",
      bill_date: spec.billDate,
      period_start: spec.periodStart ?? "",
      period_end: spec.periodEnd ?? "",
      due_date: spec.dueDate ?? "",
      previous_balance: spec.previous === undefined ? "" : signed(spec.previous),
      payments: spec.payments === undefined ? "" : signed(spec.payments),
      new_charges: "",
      total_due: "",
      contract_end_date: spec.contractEnd ?? "",
      page_count: spec.pages.length,
    },
    lines: [],
    services: [],
    notes: [],
  };
  const { doc, done } = newDoc(spec.name);
  const state = { heading: "" };
  // The new charges are what the detail lines add up to. Rows that restate a total are filled from it, so
  // a bill prints the totals its own lines make: "later: 'all'" is the whole, "sumPrev" the lines since
  // the last such row on the page.
  let charges = 0;
  for (const page of spec.pages) {
    for (const item of page.items) {
      if (item.r && !item.r.sub && !item.r.payment) charges += item.r.c;
    }
  }
  for (const page of spec.pages) {
    let running = 0;
    for (const item of page.items) {
      if (!item.r) continue;
      const r = item.r;
      if (r.sumPrev) {
        r.c = running;
        running = 0;
      } else if (!r.sub && !r.payment) running += r.c;
      if (r.later === "all") r.c = charges;
    }
  }
  for (const page of spec.pages) {
    for (const item of page.items) {
      if (!item.r) continue;
      const r = item.r;
      r.shown = dollars(r.c, spec.creditStyle ?? "minus");
      r.label = r.wrapFirst ?? (r.numbered ? `${r.numbered}. ${r.d}` : r.d);
    }
  }
  answer.header.new_charges = signed(spec.newChargesOverride ?? charges);
  answer.header.total_due = signed(
    (spec.previous ?? 0) - Math.abs(spec.payments ?? 0) + (spec.newChargesOverride ?? charges),
  );
  spec.pages.forEach((page, index) => {
    drawPage(doc, spec, page, index + 1, spec.pages.length, answer, state);
  });
  // Services are listed on the first page after its rows, as printed text.
  spec.services?.forEach((service, i) => {
    answer.services.push({
      page: 1,
      quote: service.quote,
      kind: service.kind,
      name: service.name ?? "",
      speed_down_mbps: service.down ?? -1,
      speed_up_mbps: service.up ?? -1,
      line_count: service.count ?? -1,
      phone_number: service.phone ?? "",
      equipment: service.equipment ?? "",
      service_address: service.address ?? "",
    });
    doc.switchToPage(0);
    doc.font("Helvetica").fontSize(9);
    run(doc, service.quote, LEFT, 700 - i * 13);
  });
  doc.end();
  return { done, answer, charges };
}

// ---------------------------------------------------------------------------------------------
// The bills

const r = (d, c, extra = {}) => ({ r: { d, c, ...extra } });
const sub = (d, c, extra = {}) => ({ r: { d, c, sub: true, ...extra } });

function cable() {
  const spec = {
    name: "cable-three-page",
    vendor: "Northline Business Internet",
    account: "8812 4470 0931",
    invoice: "",
    billDate: "2026-11-12",
    billDateText: "Nov 12, 2026",
    periodStart: "2026-11-12",
    periodEnd: "2026-12-11",
    dueDate: "2026-12-02",
    previous: 0,
    payments: 0,
    columns: "two",
    creditStyle: "minus",
    pages: [
      {
        title: "Your bill at a glance",
        items: [
          {
            t: "Billing date Nov 12, 2026    Service period Nov 12, 2026 to Dec 11, 2026    Payment due by Dec 02, 2026",
          },
          { gap: 6 },
          { h: "Monthly statement summary" },
          sub("Previous balance", 0),
          sub("New charges", 0, { later: true }),
          { gap: 6 },
          {
            t: "News: your promotional discount on Business Internet 300 ends on Feb 20, 2027.",
            note: { kind: "promo_end", date: "2027-02-20" },
          },
        ],
      },
      {
        title: "Service details",
        items: [
          { h: "Regular monthly charges" },
          r("Business Internet 300 Mbps", cents(89.99), { svc: 0 }),
          r("New customer promotional discount", cents(-20), { svc: 0 }),
          {
            t: "Promotional price ends Feb 20, 2027",
            note: { kind: "promo_end", date: "2027-02-20", onLast: true },
          },
          r("Voice line (5 lines)", cents(75), { svc: 1 }),
          r("Cable modem rental", cents(14), { svc: 2 }),
          { gap: 4 },
          { h: "Other charges and credits" },
          r("Outage credit, Oct 29 to Oct 30", cents(-6.25)),
          r("Static IP address (one)", cents(15)),
        ],
      },
      {
        title: "Taxes, surcharges and fees",
        items: [
          { h: "Taxes, surcharges and fees" },
          r("Regulatory cost recovery", cents(11.4)),
          r("Universal connectivity charge", cents(3.87)),
          r("Franchise fee", cents(5.12)),
          r("State communications tax", cents(9.64)),
          r("911 fee", cents(1.2)),
          r("Sales tax", cents(8.31)),
        ],
      },
    ],
    services: [
      {
        kind: "internet",
        name: "Business Internet 300",
        down: 300,
        up: 30,
        quote: "Business Internet 300: download speeds up to 300 Mbps, upload up to 30 Mbps",
        address: "410 Alder Row, Suite 2, Ashford, OR 97000",
      },
      {
        kind: "phone_line",
        name: "Voice line",
        count: 5,
        quote: "Voice line: 5 lines on this account",
      },
      {
        kind: "equipment",
        name: "Cable modem",
        equipment: "Model NB-3200 cable modem (rented)",
        quote: "Equipment: Model NB-3200 cable modem (rented)",
      },
    ],
  };
  // The summary row restates the new charges: marked as a subtotal, as the reader is told to.
  const total = spec.pages
    .flatMap((p) => p.items)
    .filter((i) => i.r && !i.r.sub)
    .reduce((s, i) => s + i.r.c, 0);
  spec.pages[0].items.find((i) => i.r?.d === "New charges").r.c = total;
  return spec;
}

function blocks() {
  const lateFee = cents(9.99);
  return {
    name: "blocks-three-col",
    vendor: "Harbor Telecom Services",
    account: "6620114",
    invoice: "",
    billDate: "2026-11-17",
    billDateText: "Nov 17, 2026",
    periodStart: "2026-11-18",
    periodEnd: "2026-12-17",
    dueDate: "2026-12-14",
    previous: cents(110.5),
    payments: -cents(110.5),
    columns: "three",
    creditStyle: "parens",
    amountsFirst: true,
    headerEveryPage: true,
    pages: [
      {
        title: "Account summary",
        items: [
          { h: "Service summary" },
          sub("Total services", 0, { later: "all" }),
          { t: "Your last bill and payment: Payment, Nov 07 - Thank you!" },
          r("Payment, Nov 07 - Thank you!", -cents(110.5), { payment: true, sub: true }),
        ],
      },
      {
        title: "Service activity: Internet",
        items: [
          { h: "Monthly charges Nov 18 - Dec 17" },
          r("Internet 50 Promotional Offer", cents(64.99), { numbered: 1, per: "Nov 18 - Dec 17" }),
          r("Static IP 8", cents(25), { numbered: 2, per: "Nov 18 - Dec 17" }),
          r("Discount for Internet bundle", -cents(10), { numbered: 3, per: "Nov 18 - Dec 17" }),
          {
            t: "Your bundle discount ends Jan 31, 2027.",
            note: { kind: "promo_end", date: "2027-01-31", onLast: true },
          },
          { h: "Surcharges and fees" },
          r("Administrative fee", cents(4.5), { numbered: 4 }),
          r("Regulatory cost recovery charge", cents(2.35), { numbered: 5 }),
          { h: "Government taxes and fees" },
          r("State 911 service fee", cents(0.75), { numbered: 6 }),
          r("State sales tax", cents(5.22), { numbered: 7 }),
          sub("Total for Internet", 0, { sumPrev: true }),
          { h: "Activity since last bill: Oct 18 - Nov 17" },
          r("Late payment charge", lateFee, { numbered: 8, per: "Oct 18 - Nov 17" }),
          { gap: 4 },
          // A label that breaks across the page: its first words at the foot of this page, its
          // last words at the head of the next.
          { h: "Equipment" },
          r("Static address block, service for the", cents(12), {
            numbered: 9,
            wrapFirst: "9. Static address block, service for the",
            d: "Static address block, service for the second location",
          }),
        ],
      },
      {
        title: "Service activity: Phone",
        items: [
          { cont: "second location" },
          { h: "Monthly charges Nov 18 - Dec 17" },
          r("Phone Unlimited North America", cents(39), { numbered: 10, per: "Nov 18 - Dec 17" }),
          r("Phone Unlimited North America", cents(39), {
            numbered: 11,
            per: "Nov 18 - Dec 17",
            svc: 1,
          }),
          { h: "Surcharges and fees" },
          r("Federal universal service charge", cents(5.9), { numbered: 12 }),
          { h: "Government taxes and fees" },
          r("City sales tax", cents(3.14), { numbered: 13 }),
          sub("Total for Phone", 0, { sumPrev: true }),
          { h: "Important information" },
          { t: "Late payment: a charge applies to balances not paid by the due date." },
        ],
      },
    ],
    services: [
      {
        kind: "internet",
        name: "Internet 50",
        down: 50,
        quote: "Internet 50 Promotional Offer",
        address: "88 Quay Street, Harbor Point, WA 98000",
      },
      {
        kind: "phone_line",
        name: "Phone Unlimited North America",
        count: 2,
        phone: "206.555.0140",
        quote: "Phone Unlimited North America 206.555.0140",
      },
    ],
  };
}

// The page's reader lines for "Total ..." summary rows are filled in from the detail afterwards.
function wireless() {
  const pages = [
    { title: "Quick bill summary", items: [{ h: "Quick bill summary" }] },
    { title: "Overview of lines", items: [{ h: "Overview of lines" }] },
  ];
  const lines = [
    "Ana Reyes",
    "Bo Chen",
    "Cy Patel",
    "Dee Okafor",
    "Eli Novak",
    "Fay Lindqvist",
    "Gus Moreau",
    "Hana Ito",
    "Ivo Brandt",
    "Jo Walsh",
    "Kit Alvarez",
    "Lena Sokolov",
  ];
  let monthly = 0;
  let usage = 0;
  let sur = 0;
  lines.forEach((name, i) => {
    const number = `425-555-${String(2000 + i * 37).padStart(4, "0")}`;
    const plan = cents(i % 3 === 0 ? 45 : 35);
    const insurance = i % 4 === 0 ? cents(7) : 0;
    const overage = i === 5 ? cents(15) : 0;
    const fee = cents(3.33);
    const items = [
      { h: `Summary for ${name}: ${number}` },
      r(`Unlimited plan ${number}`, plan, { per: "Nov 20 - Dec 19" }),
    ];
    if (insurance) items.push(r(`Device protection ${number}`, insurance));
    if (overage) items.push(r(`Data overage 1 GB ${number}`, overage));
    items.push(r(`Regulatory charge ${number}`, fee));
    items.push(sub(`Total current charges for ${number}`, plan + insurance + overage + fee));
    pages.push({ title: `Charges for ${name}`, items });
    monthly += plan + insurance;
    usage += overage;
    sur += fee;
  });
  const grand = monthly + usage + sur;
  pages[0].items.push(
    sub("Previous balance", cents(402.11)),
    sub("Payment received - thank you", -cents(402.11)),
    sub("Monthly access charges", monthly),
    sub("Usage charges", usage),
    sub("Company surcharges", sur),
    sub("Total current charges", grand),
  );
  pages[1].items.push(...lines.map((name, i) => sub(`Charges for page: ${name}`, 0, { later: i })));
  return {
    name: "wireless-long",
    vendor: "Cedar Mobile Business",
    account: "301245677-00001",
    invoice: "1503541657",
    billDate: "2026-11-19",
    billDateText: "November 19, 2026",
    periodStart: "2026-10-20",
    periodEnd: "2026-11-19",
    dueDate: "2026-12-14",
    previous: cents(402.11),
    payments: -cents(402.11),
    columns: "two",
    creditStyle: "cr",
    headerEveryPage: true,
    pages,
    services: [
      {
        kind: "mobile_line",
        name: "Unlimited plan",
        count: 12,
        quote: "Unlimited plan on 12 lines",
      },
    ],
    postFix: (spec) => {
      // The overview rows carry each line's total, so they restate the detail.
      const totals = spec.pages
        .slice(2)
        .map((p) => p.items.find((i) => i.r?.d.startsWith("Total current")).r.c);
      spec.pages[1].items.filter((i) => i.r).forEach((item, i) => (item.r.c = totals[i]));
    },
  };
}

function voip() {
  return {
    name: "voip-table",
    vendor: "Lakeside Voice Cloud",
    account: "3590604",
    invoice: "40001234567",
    billDate: "2026-11-05",
    billDateText: "11/05/2026",
    periodStart: "2026-11-05",
    periodEnd: "2026-12-04",
    dueDate: "2026-12-05",
    previous: 0,
    payments: 0,
    columns: "table4",
    creditStyle: "minus",
    pages: [
      {
        title: "Invoice details: Service location Site 0042, 17 Mill Lane, Dunmore, PA 18000",
        items: [
          { h: "Service offering" },
          r("Business Phone Service Enterprise, 36 month", cents(15.95), {
            qty: "1",
            unit: "$15.95",
            svc: 0,
          }),
          r("Additional users", cents(159.5), { qty: "10", unit: "$15.95", svc: 0 }),
          { h: "Recurring add-ons" },
          r("Auto attendant", cents(10), { qty: "1", unit: "$10.00" }),
          r("Call recording", cents(20), { qty: "2", unit: "$10.00" }),
          { h: "Taxes and fees" },
          r("Federal FCC regulatory fee", cents(0.17)),
          r("State communications service tax", cents(7.62)),
          r("State E-911", cents(8.25)),
          r("Federal FUSF", cents(10.91)),
          r("E911 fee", cents(13.75)),
          r("Regulatory recovery fee", cents(44.25)),
          sub("Taxes and fees subtotal", cents(84.95)),
        ],
      },
      {
        title: "Totals and remit to",
        items: [
          sub("Invoice subtotal", 0, { later: "all" }),
          {
            t: "Contract 1122334: 36 month term ends Nov 04, 2028.",
            note: { kind: "contract_end", date: "2028-11-04" },
          },
          { t: "Phone numbers on this account: 570.555.0101 to 570.555.0111" },
        ],
      },
    ],
    contractEnd: "2028-11-04",
    services: [
      {
        kind: "phone_line",
        name: "Business Phone Service Enterprise",
        count: 11,
        quote: "Business Phone Service Enterprise, 36 month: quantity 1 plus 10 additional users",
      },
    ],
  };
}

function carrier() {
  return {
    name: "carrier-invoice",
    vendor: "Redwood Carrier Networks",
    account: "1-4472-8830-1902",
    invoice: "",
    billDate: "2026-11-03",
    billDateText: "Nov 3, 2026",
    periodStart: "2026-11-01",
    periodEnd: "2026-11-30",
    dueDate: "2026-12-03",
    previous: 0,
    payments: 0,
    columns: "three",
    creditStyle: "minus",
    pages: [
      {
        title: "Charge summary",
        items: [
          { h: "Charge summary" },
          sub("Recurring charges", 0, { later: "mrc" }),
          sub("One-time charges", 0, { later: "nrc" }),
          sub("Total charges", 0, { later: "all" }),
        ],
      },
      {
        title: "Account level charges",
        items: [
          { h: "Monthly recurring charges (MRC)" },
          r("Ethernet access 100 Mbps, circuit 51.L1XX.000447", cents(420), {
            per: "Nov 1 - Nov 30",
            svc: 0,
          }),
          r("Managed router", cents(65), { per: "Nov 1 - Nov 30", svc: 1 }),
          { h: "Non-recurring charges (NRC)" },
          r("Service call, one visit", cents(149), { per: "Nov 6", stacked: true }),
          r("Early renewal credit", -cents(30), { per: "Nov 1 - Nov 30" }),
        ],
      },
      {
        title: "Taxes, fees and surcharges",
        items: [
          { h: "Taxes, fees and surcharges" },
          r("Cost recovery fee", cents(36.5)),
          r("Property surcharge", cents(27.04)),
          r("Administrative expense fee", cents(3.65)),
          r("Federal universal service fund", cents(188.8)),
          r("State sales tax", cents(41.2)),
        ],
      },
    ],
    services: [
      {
        kind: "internet",
        name: "Ethernet access",
        down: 100,
        up: 100,
        quote: "Ethernet access 100 Mbps, circuit 51.L1XX.000447",
        address: "2200 Cooper Park Drive, Redmond, OR 97000",
      },
      {
        kind: "equipment",
        name: "Managed router",
        equipment: "Managed router",
        quote: "Managed router",
      },
    ],
    postFix: (spec) => {
      const all = spec.pages.flatMap((p) => p.items).filter((i) => i.r && !i.r.sub);
      const mrc = all
        .filter((i) => i.r.per === "Nov 1 - Nov 30" && i.r.c > 0)
        .reduce((s, i) => s + i.r.c, 0);
      const nrc = all.reduce((s, i) => s + i.r.c, 0) - mrc;
      spec.pages[0].items.find((i) => i.r?.later === "mrc").r.c = mrc;
      spec.pages[0].items.find((i) => i.r?.later === "nrc").r.c = nrc;
    },
  };
}

// The same account two months apart, each line printing its period and tied to a service, and the
// internet charge $10 higher the second time: what a price rise looks like when both bills can be read
// completely.
function monthly(month) {
  const m = {
    september: {
      billDate: "2026-09-03",
      billDateText: "Sep 3, 2026",
      periodStart: "2026-09-01",
      periodEnd: "2026-09-30",
      per: "Sep 1 - Sep 30",
      dueDate: "2026-09-23",
      internet: 89.99,
    },
    november: {
      billDate: "2026-11-03",
      billDateText: "Nov 3, 2026",
      periodStart: "2026-11-01",
      periodEnd: "2026-11-30",
      per: "Nov 1 - Nov 30",
      dueDate: "2026-11-23",
      internet: 99.99,
    },
  }[month];
  return {
    name: `monthly-${month}`,
    vendor: "Harbor Telecom Services",
    account: "5510092",
    billDate: m.billDate,
    billDateText: m.billDateText,
    periodStart: m.periodStart,
    periodEnd: m.periodEnd,
    dueDate: m.dueDate,
    previous: 0,
    payments: 0,
    columns: "three",
    creditStyle: "minus",
    pages: [
      {
        title: "Monthly bill",
        items: [
          { h: "Monthly charges" },
          r("Business Internet 300", cents(m.internet), { per: m.per, svc: 0 }),
          r("Static address", cents(15), { per: m.per, svc: 0 }),
          r("Voice lines", cents(75), { per: m.per, svc: 1 }),
          { h: "Government taxes and fees" },
          r("State sales tax", cents(8.31)),
          sub("Total charges", 0, { later: "all" }),
        ],
      },
    ],
    services: [
      {
        kind: "internet",
        name: "Business Internet 300",
        down: 300,
        up: 30,
        quote: "Business Internet 300: up to 300 Mbps down, 30 Mbps up",
      },
      {
        kind: "phone_line",
        name: "Voice lines",
        count: 5,
        quote: "Voice lines: 5 lines on this account",
      },
    ],
  };
}

async function scan(answer) {
  // A page of shapes only: what a scan looks like to a text extractor. Same reading as the cable bill.
  const { doc, done } = newDoc("scan");
  for (let page = 0; page < 3; page++) {
    if (page > 0) doc.addPage();
    doc.rect(54, 54, 500, 24).stroke();
    for (let i = 0; i < 20; i++) doc.rect(54, 100 + i * 20, 380 + (i % 5) * 20, 8).fill("#444");
  }
  doc.end();
  return { pdf: await done, answer };
}

// The smallest valid PNG: one white pixel.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==",
  "base64",
);

// ---------------------------------------------------------------------------------------------
// Expected results, worked out from the drawing, never from the checks.

async function make() {
  const files = new Map();
  const put = (name, file, data) => files.set(`${name}/${file}`, data);
  const bills = [
    cable(),
    blocks(),
    wireless(),
    voip(),
    carrier(),
    monthly("september"),
    monthly("november"),
  ];
  const answers = {};
  for (const spec of bills) {
    spec.postFix?.(spec);
    const { done, answer, charges } = build(spec);
    const pdf = await done;
    answers[spec.name] = answer;
    put(spec.name, "bill.pdf", pdf);
    put(spec.name, "answer.json", `${JSON.stringify(answer, null, 2)}\n`);
    const detail = answer.lines.filter((l) => !l.is_subtotal);
    put(
      spec.name,
      "expected.json",
      `${JSON.stringify(
        {
          today: TODAY,
          contentType: "application/pdf",
          status: "read",
          reason: null,
          checkLevel: "text_checked",
          pageCount: spec.pages.length,
          billDate: spec.billDate,
          accountLast4: spec.account.replace(/[\s-]+/g, "").slice(-4),
          newChargesCents: spec.newChargesOverride ?? charges,
          lineCount: answer.lines.length,
          chargeLineCount: detail.length,
          serviceCount: answer.services.length,
          noteCount: answer.notes.length,
        },
        null,
        2,
      )}\n`,
    );
  }
  const cableAnswer = answers["cable-three-page"];
  const s = await scan(cableAnswer);
  put("scan-pdf", "bill.pdf", s.pdf);
  put("scan-pdf", "answer.json", `${JSON.stringify(cableAnswer, null, 2)}\n`);
  put(
    "scan-pdf",
    "expected.json",
    `${JSON.stringify({ today: TODAY, contentType: "application/pdf", status: "read", reason: null, checkLevel: "scan", pageCount: 3 }, null, 2)}\n`,
  );
  put("image-png", "bill.png", PNG);
  // A picture is one page: the reader says page 1 for everything on it.
  const onePage = JSON.parse(JSON.stringify(cableAnswer));
  for (const row of [...onePage.lines, ...onePage.services, ...onePage.notes]) row.page = 1;
  onePage.header.page_count = 1;
  put("image-png", "answer.json", `${JSON.stringify(onePage, null, 2)}\n`);
  put(
    "image-png",
    "expected.json",
    `${JSON.stringify({ today: TODAY, contentType: "image/png", status: "read", reason: null, checkLevel: "image", pageCount: 1 }, null, 2)}\n`,
  );
  put(
    "corrupt-pdf",
    "bill.pdf",
    Buffer.from("%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nthis file is cut off here"),
  );
  put("corrupt-pdf", "answer.json", `${JSON.stringify(cableAnswer, null, 2)}\n`);
  put(
    "corrupt-pdf",
    "expected.json",
    `${JSON.stringify({ today: TODAY, contentType: "application/pdf", status: "read", reason: null, checkLevel: "scan" }, null, 2)}\n`,
  );
  return files;
}

const check = process.argv.includes("--check");
const files = await make();
let differs = 0;
for (const [path, data] of files) {
  const file = join(OUT, path);
  if (check) {
    if (!existsSync(file) || !readFileSync(file).equals(Buffer.from(data))) {
      console.error(`differs: ${path}`);
      differs += 1;
    }
  } else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
}
if (check) process.exit(differs ? 1 : 0);
console.log(`wrote ${files.size} files to ${OUT}`);
