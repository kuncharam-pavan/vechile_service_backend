/**
 * Sample workshop data for a fresh installation (`npm run db:seed`).
 *
 * Idempotent and non-destructive: every record is found by its natural key
 * (e-mail, phone, code, name, registration number) and only created when it is
 * missing. Nothing is updated, deleted or truncated, so it is safe to run again
 * and safe on a database that already holds real data. Existing users keep their
 * passwords. No payments, invoices or revenue are created.
 *
 * Runs directly with Node 24 (type stripping): keep this file to erasable
 * TypeScript syntax and self-contained (packages only, no relative imports).
 */
import 'dotenv/config';
import { PrismaClient, type LabourRateType, type Prisma, type UserRole, type VehicleType } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as bcrypt from 'bcrypt';

// Same rules as the API (src/auth/DTO/auth.dto.ts, src/auth/auth.service.ts).
const PASSWORD_RULE = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;
const BCRYPT_ROUNDS = 12;

// Same driver settings as src/prisma/prisma.service.ts (schema uses engineType = "client").
const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 30_000 }),
});

interface Tally {
  created: number;
  existing: number;
}
const tallies = new Map<string, Tally>();
function count(kind: string, created: boolean) {
  const t = tallies.get(kind) ?? { created: 0, existing: 0 };
  if (created) t.created += 1;
  else t.existing += 1;
  tallies.set(kind, t);
}

// ─────────────────────────────────────────────── data

const STAFF: { name: string; email: string; phone: string; role: UserRole }[] = [
  { name: 'Arjun Mehta', email: 'admin@apexautocare.in', phone: '9848012301', role: 'ADMIN' },
  { name: 'Priya Sharma', email: 'advisor@apexautocare.in', phone: '9848012302', role: 'SERVICE_ADVISOR' },
  { name: 'Lakshmi Iyer', email: 'accountant@apexautocare.in', phone: '9848012303', role: 'ACCOUNTANT' },
  { name: 'Ravi Kumar', email: 'ravi.kumar@apexautocare.in', phone: '9848012311', role: 'MECHANIC' },
  { name: 'Suresh Reddy', email: 'suresh.reddy@apexautocare.in', phone: '9848012312', role: 'MECHANIC' },
  { name: 'Imran Shaikh', email: 'imran.shaikh@apexautocare.in', phone: '9848012313', role: 'MECHANIC' },
];

/** Technician profiles; `email` links the profile to the staff login of the same address. */
const TECHNICIANS: {
  name: string;
  phone: string;
  email: string;
  specialization: string;
  skillLevel: string;
  hourlyRate: number;
  joinedAt: string;
  login: boolean;
}[] = [
  {
    name: 'Ravi Kumar',
    phone: '9848012311',
    email: 'ravi.kumar@apexautocare.in',
    specialization: 'Engine & periodic maintenance',
    skillLevel: 'Senior',
    hourlyRate: 450,
    joinedAt: '2019-06-03',
    login: true,
  },
  {
    name: 'Suresh Reddy',
    phone: '9848012312',
    email: 'suresh.reddy@apexautocare.in',
    specialization: 'Brakes, suspension & steering',
    skillLevel: 'Senior',
    hourlyRate: 420,
    joinedAt: '2020-02-17',
    login: true,
  },
  {
    name: 'Imran Shaikh',
    phone: '9848012313',
    email: 'imran.shaikh@apexautocare.in',
    specialization: 'AC & auto electricals',
    skillLevel: 'Intermediate',
    hourlyRate: 380,
    joinedAt: '2022-08-01',
    login: true,
  },
  {
    name: 'Venkatesh Naidu',
    phone: '9848012314',
    email: 'venkatesh.naidu@apexautocare.in',
    specialization: 'Body shop & detailing',
    skillLevel: 'Intermediate',
    hourlyRate: 350,
    joinedAt: '2023-01-09',
    login: false,
  },
  {
    name: 'Anil Yadav',
    phone: '9848012315',
    email: 'anil.yadav@apexautocare.in',
    specialization: 'Two-wheeler service',
    skillLevel: 'Junior',
    hourlyRate: 300,
    joinedAt: '2024-04-15',
    login: false,
  },
];

const CATEGORIES: { name: string; description: string }[] = [
  { name: 'Periodic Maintenance', description: 'Scheduled services, oil and filter changes, multi-point checks' },
  { name: 'Brakes & Suspension', description: 'Brake pads, discs, fluid, shock absorbers and steering' },
  { name: 'AC & Electricals', description: 'Air conditioning, batteries, lighting and wiring' },
  { name: 'Engine & Transmission', description: 'Diagnostics, clutch, gearbox and engine repairs' },
  { name: 'Tyres & Wheels', description: 'Alignment, balancing, rotation and tyre replacement' },
  { name: 'Body & Detailing', description: 'Washing, interior cleaning, polishing and minor body work' },
  { name: 'Two-Wheeler Service', description: 'Scooters and motorcycles' },
];

const PACKAGES: {
  code: string;
  name: string;
  category: string;
  labourCharge: number;
  estimatedMinutes: number;
  recommendedEveryKm: number | null;
  description: string;
  inclusions: string[];
}[] = [
  {
    code: 'PM-BASIC',
    name: 'Basic Service',
    category: 'Periodic Maintenance',
    labourCharge: 1499,
    estimatedMinutes: 120,
    recommendedEveryKm: 5000,
    description: 'Oil and oil filter change with a 25-point inspection',
    inclusions: ['Engine oil replacement', 'Oil filter replacement', '25-point inspection', 'Top-up of all fluids', 'Exterior wash'],
  },
  {
    code: 'PM-STANDARD',
    name: 'Standard Service',
    category: 'Periodic Maintenance',
    labourCharge: 2499,
    estimatedMinutes: 180,
    recommendedEveryKm: 10000,
    description: 'Recommended every 10,000 km or 6 months',
    inclusions: [
      'Engine oil replacement',
      'Oil and air filter replacement',
      'Brake cleaning and adjustment',
      'Battery check',
      'Wheel rotation',
      '40-point inspection',
      'Exterior wash and vacuum',
    ],
  },
  {
    code: 'PM-COMPREHENSIVE',
    name: 'Comprehensive Service',
    category: 'Periodic Maintenance',
    labourCharge: 3999,
    estimatedMinutes: 300,
    recommendedEveryKm: 20000,
    description: 'Complete care including cabin filter, spark plugs and coolant check',
    inclusions: [
      'Engine oil replacement',
      'Oil, air and cabin filter replacement',
      'Spark plug inspection or replacement',
      'Coolant and brake fluid check',
      'Throttle body cleaning',
      'Wheel alignment and balancing',
      '60-point inspection',
      'Interior vacuum and exterior foam wash',
    ],
  },
  {
    code: 'AC-SERVICE',
    name: 'AC Service & Gas Top-up',
    category: 'AC & Electricals',
    labourCharge: 1899,
    estimatedMinutes: 120,
    recommendedEveryKm: null,
    description: 'Cooling performance check, leak test and refrigerant top-up',
    inclusions: ['Leak test', 'Refrigerant top-up', 'Condenser cleaning', 'Cabin filter cleaning', 'Vent temperature check'],
  },
  {
    code: 'BRAKE-SERVICE',
    name: 'Brake Service',
    category: 'Brakes & Suspension',
    labourCharge: 999,
    estimatedMinutes: 90,
    recommendedEveryKm: 15000,
    description: 'Front and rear brake inspection, cleaning and adjustment',
    inclusions: ['Brake pad and shoe inspection', 'Disc and drum cleaning', 'Brake fluid level check', 'Hand-brake adjustment'],
  },
  {
    code: 'WHEEL-CARE',
    name: 'Wheel Alignment & Balancing',
    category: 'Tyres & Wheels',
    labourCharge: 799,
    estimatedMinutes: 60,
    recommendedEveryKm: 10000,
    description: 'Computerised four-wheel alignment with balancing',
    inclusions: ['Four-wheel alignment', 'Wheel balancing', 'Tyre pressure check', 'Tyre wear report'],
  },
  {
    code: 'DETAIL-INTERIOR',
    name: 'Interior Deep Cleaning',
    category: 'Body & Detailing',
    labourCharge: 1999,
    estimatedMinutes: 180,
    recommendedEveryKm: null,
    description: 'Seats, carpets, roof lining and dashboard cleaning',
    inclusions: ['Seat shampoo', 'Carpet cleaning', 'Dashboard polish', 'AC vent sanitisation'],
  },
  {
    code: 'BIKE-GENERAL',
    name: 'Two-Wheeler General Service',
    category: 'Two-Wheeler Service',
    labourCharge: 699,
    estimatedMinutes: 90,
    recommendedEveryKm: 3000,
    description: 'Oil change, chain lubrication and brake adjustment',
    inclusions: ['Engine oil replacement', 'Chain cleaning and lubrication', 'Brake adjustment', 'Carburettor or throttle body cleaning', 'Wash'],
  },
];

const LABOUR_RATES: { code: string; name: string; category: string | null; rateType: LabourRateType; amount: number; description: string }[] = [
  { code: 'LAB-GENERAL', name: 'General mechanical labour', category: null, rateType: 'HOURLY', amount: 650, description: 'Per hour' },
  {
    code: 'LAB-DIAGNOSTICS',
    name: 'Computerised diagnostics (OBD scan)',
    category: 'Engine & Transmission',
    rateType: 'FLAT',
    amount: 500,
    description: 'Fault code scan and report',
  },
  {
    code: 'LAB-BRAKE-PADS',
    name: 'Brake pad replacement (per axle)',
    category: 'Brakes & Suspension',
    rateType: 'FLAT',
    amount: 600,
    description: 'Fitting labour, parts extra',
  },
  {
    code: 'LAB-AC-GAS',
    name: 'AC gas recharge',
    category: 'AC & Electricals',
    rateType: 'FLAT',
    amount: 900,
    description: 'Evacuation and recharge, gas extra',
  },
  {
    code: 'LAB-ELECTRICAL',
    name: 'Electrical repair labour',
    category: 'AC & Electricals',
    rateType: 'HOURLY',
    amount: 700,
    description: 'Per hour',
  },
  {
    code: 'LAB-CLUTCH',
    name: 'Clutch overhaul',
    category: 'Engine & Transmission',
    rateType: 'FLAT',
    amount: 3500,
    description: 'Removal and refitting of the gearbox, parts extra',
  },
  {
    code: 'LAB-SUSPENSION',
    name: 'Shock absorber replacement (pair)',
    category: 'Brakes & Suspension',
    rateType: 'FLAT',
    amount: 1200,
    description: 'Fitting labour, parts extra',
  },
  { code: 'LAB-WASH', name: 'Exterior foam wash', category: 'Body & Detailing', rateType: 'FLAT', amount: 350, description: 'Car wash' },
];

const SUPPLIERS: { name: string; contactPerson: string; phone: string; email: string; address: string }[] = [
  {
    name: 'Deccan Auto Spares',
    contactPerson: 'Mahesh Gupta',
    phone: '9440123401',
    email: 'orders@deccanautospares.example',
    address: 'Plot 14, Auto Nagar, Hyderabad 500070',
  },
  {
    name: 'Sri Lakshmi Motor Parts',
    contactPerson: 'Srinivas Rao',
    phone: '9440123402',
    email: 'sales@srilakshmimotorparts.example',
    address: '3-5-112, Ranigunj, Secunderabad 500003',
  },
  {
    name: 'Hyderabad Lubricants & Filters',
    contactPerson: 'Farhan Ali',
    phone: '9440123403',
    email: 'supply@hydlubes.example',
    address: '8-2-293, Road No. 12, Banjara Hills, Hyderabad 500034',
  },
  {
    name: 'Charminar Tyre & Battery House',
    contactPerson: 'Ramesh Jain',
    phone: '9440123404',
    email: 'contact@charminartyres.example',
    address: '22-7-269, Pathergatti, Hyderabad 500002',
  },
];

const PARTS: {
  partCode: string;
  partName: string;
  category: string;
  brand: string;
  partPrice: number;
  costPrice: number;
  openingStock: number;
  minimumStock: number;
  location: string;
  supplier: string;
}[] = [
  { partCode: 'OIL-5W30-1L', partName: 'Engine oil 5W-30 fully synthetic (1 L)', category: 'Lubricants', brand: 'Castrol', partPrice: 780, costPrice: 610, openingStock: 60, minimumStock: 20, location: 'Rack A1', supplier: 'Hyderabad Lubricants & Filters' },
  { partCode: 'OIL-10W30-1L', partName: 'Engine oil 10W-30 semi synthetic (1 L)', category: 'Lubricants', brand: 'Mobil', partPrice: 540, costPrice: 420, openingStock: 48, minimumStock: 15, location: 'Rack A1', supplier: 'Hyderabad Lubricants & Filters' },
  { partCode: 'OIL-BIKE-20W40', partName: 'Motorcycle oil 20W-40 (1 L)', category: 'Lubricants', brand: 'Motul', partPrice: 420, costPrice: 320, openingStock: 30, minimumStock: 10, location: 'Rack A2', supplier: 'Hyderabad Lubricants & Filters' },
  { partCode: 'FLT-OIL-MS01', partName: 'Oil filter (Maruti Suzuki petrol)', category: 'Filters', brand: 'Bosch', partPrice: 320, costPrice: 210, openingStock: 25, minimumStock: 8, location: 'Rack B1', supplier: 'Deccan Auto Spares' },
  { partCode: 'FLT-OIL-HY02', partName: 'Oil filter (Hyundai petrol/diesel)', category: 'Filters', brand: 'Bosch', partPrice: 360, costPrice: 240, openingStock: 20, minimumStock: 8, location: 'Rack B1', supplier: 'Deccan Auto Spares' },
  { partCode: 'FLT-AIR-HY02', partName: 'Air filter (Hyundai Creta/Verna)', category: 'Filters', brand: 'Mann', partPrice: 650, costPrice: 450, openingStock: 12, minimumStock: 4, location: 'Rack B2', supplier: 'Deccan Auto Spares' },
  { partCode: 'FLT-CABIN-UNI', partName: 'Cabin AC filter (activated carbon)', category: 'Filters', brand: 'Mann', partPrice: 690, costPrice: 470, openingStock: 15, minimumStock: 5, location: 'Rack B2', supplier: 'Deccan Auto Spares' },
  { partCode: 'BRK-PAD-FR-MS', partName: 'Front brake pad set (Maruti Suzuki Swift/Dzire)', category: 'Brakes', brand: 'Brembo', partPrice: 1850, costPrice: 1320, openingStock: 10, minimumStock: 4, location: 'Rack C1', supplier: 'Sri Lakshmi Motor Parts' },
  { partCode: 'BRK-PAD-FR-HY', partName: 'Front brake pad set (Hyundai i20/Creta)', category: 'Brakes', brand: 'Brembo', partPrice: 2150, costPrice: 1560, openingStock: 8, minimumStock: 4, location: 'Rack C1', supplier: 'Sri Lakshmi Motor Parts' },
  { partCode: 'BRK-FLUID-DOT4', partName: 'Brake fluid DOT 4 (500 ml)', category: 'Brakes', brand: 'Bosch', partPrice: 380, costPrice: 260, openingStock: 18, minimumStock: 6, location: 'Rack C2', supplier: 'Sri Lakshmi Motor Parts' },
  { partCode: 'SPK-PLUG-IRD', partName: 'Iridium spark plug', category: 'Ignition', brand: 'NGK', partPrice: 690, costPrice: 480, openingStock: 32, minimumStock: 12, location: 'Rack D1', supplier: 'Deccan Auto Spares' },
  { partCode: 'COOLANT-1L', partName: 'Long-life coolant concentrate (1 L)', category: 'Lubricants', brand: 'Prestone', partPrice: 450, costPrice: 310, openingStock: 20, minimumStock: 6, location: 'Rack A3', supplier: 'Hyderabad Lubricants & Filters' },
  { partCode: 'AC-GAS-R134A', partName: 'AC refrigerant R134a (per 100 g)', category: 'AC & Electricals', brand: 'Refron', partPrice: 250, costPrice: 160, openingStock: 40, minimumStock: 10, location: 'Cage E1', supplier: 'Deccan Auto Spares' },
  { partCode: 'BAT-35AH', partName: 'Car battery 35 Ah', category: 'AC & Electricals', brand: 'Exide', partPrice: 4800, costPrice: 3900, openingStock: 5, minimumStock: 2, location: 'Floor F1', supplier: 'Charminar Tyre & Battery House' },
  { partCode: 'WIPER-BLADE-22', partName: 'Wiper blade 22 in', category: 'Accessories', brand: 'Bosch', partPrice: 450, costPrice: 290, openingStock: 3, minimumStock: 6, location: 'Rack D2', supplier: 'Deccan Auto Spares' },
  { partCode: 'CHAIN-LUBE-150', partName: 'Chain lubricant spray (150 ml)', category: 'Lubricants', brand: 'Motul', partPrice: 320, costPrice: 230, openingStock: 14, minimumStock: 5, location: 'Rack A2', supplier: 'Hyderabad Lubricants & Filters' },
];

const CUSTOMERS: {
  name: string;
  email: string;
  phone: string;
  city: string;
  address: string;
  vehicles: {
    registrationNumber: string;
    type: VehicleType;
    brand: string;
    model: string;
    variant: string;
    manufacturingYear: number;
    color: string;
    fuelType: string;
    transmission: string;
    currentMileage: number;
  }[];
}[] = [
  {
    name: 'Anita Sharma',
    email: 'anita.sharma@example.in',
    phone: '9876543210',
    city: 'Hyderabad',
    address: 'Flat 302, Lake View Residency, Madhapur',
    vehicles: [
      { registrationNumber: 'TS09EA1234', type: 'SUV', brand: 'Hyundai', model: 'Creta', variant: 'SX 1.5 Petrol', manufacturingYear: 2021, color: 'Polar White', fuelType: 'Petrol', transmission: 'Manual', currentMileage: 42150 },
    ],
  },
  {
    name: 'Rahul Verma',
    email: 'rahul.verma@example.in',
    phone: '9123456780',
    city: 'Secunderabad',
    address: '12-2-45, West Marredpally',
    vehicles: [
      { registrationNumber: 'TS10AB4321', type: 'CAR', brand: 'Maruti Suzuki', model: 'Swift', variant: 'ZXi', manufacturingYear: 2019, color: 'Solid Fire Red', fuelType: 'Petrol', transmission: 'Manual', currentMileage: 61800 },
      { registrationNumber: 'TS08GH7788', type: 'BIKE', brand: 'Royal Enfield', model: 'Classic 350', variant: 'Signals', manufacturingYear: 2022, color: 'Stormrider Sand', fuelType: 'Petrol', transmission: 'Manual', currentMileage: 9800 },
    ],
  },
  {
    name: 'Mohammed Faisal',
    email: 'faisal.m@example.in',
    phone: '9000112233',
    city: 'Hyderabad',
    address: 'H.No. 9-4-86, Tolichowki',
    vehicles: [
      { registrationNumber: 'TS13EF5566', type: 'CAR', brand: 'Honda', model: 'City', variant: 'V CVT', manufacturingYear: 2020, color: 'Lunar Silver', fuelType: 'Petrol', transmission: 'Automatic', currentMileage: 38400 },
    ],
  },
  {
    name: 'Sneha Reddy',
    email: 'sneha.reddy@example.in',
    phone: '9701234567',
    city: 'Hyderabad',
    address: 'Villa 18, Green Meadows, Gachibowli',
    vehicles: [
      { registrationNumber: 'TS07GK9012', type: 'SUV', brand: 'Mahindra', model: 'XUV700', variant: 'AX7 Diesel', manufacturingYear: 2023, color: 'Midnight Black', fuelType: 'Diesel', transmission: 'Automatic', currentMileage: 21500 },
      { registrationNumber: 'TS07HJ3344', type: 'SCOOTER', brand: 'Honda', model: 'Activa 6G', variant: 'DLX', manufacturingYear: 2021, color: 'Pearl Siren Blue', fuelType: 'Petrol', transmission: 'Automatic', currentMileage: 14200 },
    ],
  },
  {
    name: 'Venkat Rao Kandula',
    email: 'venkat.kandula@example.in',
    phone: '9849098490',
    city: 'Kukatpally',
    address: 'Plot 221, KPHB Colony Phase 3',
    vehicles: [
      { registrationNumber: 'TS08JN6677', type: 'CAR', brand: 'Tata', model: 'Nexon EV', variant: 'Empowered', manufacturingYear: 2023, color: 'Pristine White', fuelType: 'Electric', transmission: 'Automatic', currentMileage: 18900 },
    ],
  },
  {
    name: 'Kavitha Nair',
    email: 'kavitha.nair@example.in',
    phone: '9959012345',
    city: 'Hyderabad',
    address: 'Flat 5B, Sai Towers, Begumpet',
    vehicles: [
      { registrationNumber: 'TS09KL2468', type: 'CAR', brand: 'Toyota', model: 'Innova Crysta', variant: '2.4 GX', manufacturingYear: 2018, color: 'Super White', fuelType: 'Diesel', transmission: 'Manual', currentMileage: 96500 },
    ],
  },
];

/** Upcoming appointments, relative to the day the seed runs. */
const BOOKINGS: { registrationNumber: string; inDays: number; at: string; complaint: string; packageCode: string | null; confirmed: boolean }[] = [
  { registrationNumber: 'TS13EF5566', inDays: 1, at: '10:00', complaint: 'Periodic service due at 40,000 km', packageCode: 'PM-STANDARD', confirmed: true },
  { registrationNumber: 'TS07GK9012', inDays: 2, at: '11:30', complaint: 'AC cooling weak in the afternoon', packageCode: 'AC-SERVICE', confirmed: true },
  { registrationNumber: 'TS09KL2468', inDays: 3, at: '09:30', complaint: 'Brake noise while stopping and steering vibration at speed', packageCode: 'BRAKE-SERVICE', confirmed: false },
  { registrationNumber: 'TS07HJ3344', inDays: 5, at: '15:00', complaint: 'General service and self-start problem', packageCode: null, confirmed: false },
];

// ─────────────────────────────────────────────── helpers

/** Next human-readable number, sharing the API's counters (e.g. BK-2026-00007). */
async function nextNumber(tx: Prisma.TransactionClient, prefix: string): Promise<string> {
  const year = new Date().getFullYear();
  const key = `${prefix}-${year}`;
  const counter = await tx.counter.upsert({
    where: { key },
    create: { key, value: 1 },
    update: { value: { increment: 1 } },
  });
  return `${prefix}-${year}-${String(counter.value).padStart(5, '0')}`;
}

function atLocalTime(inDays: number, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date();
  d.setDate(d.getDate() + inDays);
  d.setHours(h, m, 0, 0);
  return d;
}

// ─────────────────────────────────────────────── seeding steps

async function seedStaff(password: string) {
  // Hash once; only used for accounts that do not exist yet.
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const users = new Map<string, string>();
  for (const s of STAFF) {
    const existing = await prisma.user.findUnique({ where: { email: s.email }, select: { id: true } });
    if (existing) {
      users.set(s.email, existing.id);
      count('staff accounts', false);
      continue;
    }
    const user = await prisma.user.create({
      data: { name: s.name, email: s.email, phone: s.phone, role: s.role, passwordHash, isActive: true },
    });
    users.set(s.email, user.id);
    count('staff accounts', true);
  }
  return users;
}

async function seedTechnicians(users: Map<string, string>) {
  for (const t of TECHNICIANS) {
    const userId = t.login ? (users.get(t.email) ?? null) : null;
    const byUser = userId ? await prisma.mechanic.findUnique({ where: { userId } }) : null;
    const byPhone = byUser ?? (await prisma.mechanic.findUnique({ where: { phone: t.phone } }));
    if (byPhone) {
      count('technicians', false);
      continue;
    }
    // Link the login only when it is a mechanic account (an admin may have changed its role).
    const linkable = userId
      ? await prisma.user.findFirst({ where: { id: userId, role: 'MECHANIC' }, select: { id: true } })
      : null;
    await prisma.mechanic.create({
      data: {
        name: t.name,
        phone: t.phone,
        email: t.email,
        specialization: t.specialization,
        skillLevel: t.skillLevel,
        hourlyRate: t.hourlyRate,
        joinedAt: new Date(`${t.joinedAt}T00:00:00`),
        userId: linkable?.id ?? null,
      },
    });
    count('technicians', true);
  }
}

async function seedTaxRate() {
  const existing = await prisma.taxRate.findFirst({ where: { name: { equals: 'GST 18%', mode: 'insensitive' } } });
  if (existing) {
    count('tax rates', false);
    return;
  }
  // Becomes the default only when the workshop has no default rate yet.
  const hasDefault = (await prisma.taxRate.count({ where: { isDefault: true } })) > 0;
  await prisma.taxRate.create({ data: { name: 'GST 18%', rate: 18, isDefault: !hasDefault, isActive: true } });
  count('tax rates', true);
}

async function seedCatalogue() {
  const categoryIds = new Map<string, string>();
  for (const c of CATEGORIES) {
    const existing = await prisma.serviceCategory.findUnique({ where: { name: c.name } });
    const category = existing ?? (await prisma.serviceCategory.create({ data: c }));
    categoryIds.set(c.name, category.id);
    count('service categories', !existing);
  }

  for (const p of PACKAGES) {
    const existing = await prisma.servicePackage.findUnique({ where: { code: p.code } });
    if (!existing) {
      const categoryId = categoryIds.get(p.category);
      if (!categoryId) throw new Error(`Unknown category ${p.category} for package ${p.code}`);
      await prisma.servicePackage.create({
        data: {
          code: p.code,
          name: p.name,
          description: p.description,
          inclusions: p.inclusions,
          labourCharge: p.labourCharge,
          estimatedMinutes: p.estimatedMinutes,
          recommendedEveryKm: p.recommendedEveryKm,
          categoryId,
        },
      });
    }
    count('service packages', !existing);
  }

  for (const r of LABOUR_RATES) {
    const existing = await prisma.labourRate.findUnique({ where: { code: r.code } });
    if (!existing) {
      await prisma.labourRate.create({
        data: {
          code: r.code,
          name: r.name,
          description: r.description,
          rateType: r.rateType,
          amount: r.amount,
          categoryId: r.category ? (categoryIds.get(r.category) ?? null) : null,
        },
      });
    }
    count('labour rates', !existing);
  }
}

async function seedInventory(adminId: string | null) {
  const supplierIds = new Map<string, string>();
  for (const s of SUPPLIERS) {
    const existing = await prisma.supplier.findUnique({ where: { name: s.name } });
    const supplier = existing ?? (await prisma.supplier.create({ data: s }));
    supplierIds.set(s.name, supplier.id);
    count('suppliers', !existing);
  }

  for (const p of PARTS) {
    const existing = await prisma.part.findUnique({ where: { partCode: p.partCode } });
    if (existing) {
      count('parts', false);
      continue;
    }
    // Opening stock is booked through the stock ledger, as the API does, so the
    // movement history always explains the balance (ledger sum = available stock).
    await prisma.$transaction(async (tx) => {
      const part = await tx.part.create({
        data: {
          partCode: p.partCode,
          partName: p.partName,
          category: p.category,
          brand: p.brand,
          partPrice: p.partPrice,
          costPrice: p.costPrice,
          availableStock: p.openingStock,
          minimumStock: p.minimumStock,
          location: p.location,
          supplierId: supplierIds.get(p.supplier) ?? null,
        },
      });
      if (p.openingStock > 0) {
        await tx.stockMovement.create({
          data: {
            partId: part.id,
            type: 'ADJUSTMENT',
            quantity: p.openingStock,
            balance: p.openingStock,
            reference: p.partCode,
            note: 'Opening stock',
            createdById: adminId,
          },
        });
      }
    });
    count('parts', true);
  }
}

async function seedCustomers() {
  for (const c of CUSTOMERS) {
    const existing = await prisma.customer.findUnique({ where: { phone: c.phone } });
    const customer =
      existing ??
      (await prisma.customer.create({
        data: { name: c.name, email: c.email, phone: c.phone, city: c.city, address: c.address },
      }));
    count('customers', !existing);

    for (const v of c.vehicles) {
      const known = await prisma.vehicle.findUnique({ where: { registrationNumber: v.registrationNumber } });
      if (!known) await prisma.vehicle.create({ data: { ...v, customerId: customer.id } });
      count('vehicles', !known);
    }
  }
}

async function seedBookings() {
  for (const b of BOOKINGS) {
    const vehicle = await prisma.vehicle.findUnique({ where: { registrationNumber: b.registrationNumber } });
    if (!vehicle) continue;
    // One open booking per vehicle, as the API enforces; a re-run never adds a second.
    const open = await prisma.booking.findFirst({
      where: { vehicleId: vehicle.id, status: { in: ['PENDING', 'CONFIRMED'] } },
      select: { id: true },
    });
    if (open) {
      count('upcoming bookings', false);
      continue;
    }
    const pkg = b.packageCode ? await prisma.servicePackage.findUnique({ where: { code: b.packageCode } }) : null;
    await prisma.$transaction(async (tx) => {
      await tx.booking.create({
        data: {
          bookingNumber: await nextNumber(tx, 'BK'),
          scheduledAt: atLocalTime(b.inDays, b.at),
          complaint: b.complaint,
          status: b.confirmed ? 'CONFIRMED' : 'PENDING',
          customerId: vehicle.customerId,
          vehicleId: vehicle.id,
          servicePackageId: pkg?.isActive ? pkg.id : null,
        },
      });
    });
    count('upcoming bookings', true);
  }
}

/** Published in the README, so it is only accepted for local development and tests. */
const DEMO_PASSWORD = 'Workshop@2026';

async function main() {
  const password = process.env.SEED_PASSWORD || DEMO_PASSWORD;
  if (!PASSWORD_RULE.test(password)) {
    throw new Error('SEED_PASSWORD must be 8-72 characters and include a letter and a number');
  }
  // The seed creates active accounts, an administrator among them. With the public
  // demo password anyone could sign in to them, so outside an explicit development or
  // test environment (an unset NODE_ENV included) a private SEED_PASSWORD is required.
  const localRun = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
  if (password === DEMO_PASSWORD && !localRun) {
    throw new Error(
      'Refusing to create staff accounts with the published demo password. Set SEED_PASSWORD to a private ' +
        'password (or NODE_ENV=development for a local demo installation).',
    );
  }

  const users = await seedStaff(password);
  await seedTechnicians(users);
  await seedTaxRate();
  await seedCatalogue();
  await seedInventory(users.get('admin@apexautocare.in') ?? null);
  await seedCustomers();
  await seedBookings();

  console.log('Seed complete (created / already present):');
  for (const [kind, t] of tallies) console.log(`  ${kind.padEnd(20)} ${String(t.created).padStart(3)} / ${t.existing}`);
  const created = [...tallies.values()].reduce((s, t) => s + t.created, 0);
  if (created > 0 && (tallies.get('staff accounts')?.created ?? 0) > 0) {
    console.log('New staff accounts use the SEED_PASSWORD value (default Workshop@2026). Change it after first sign-in.');
  }
}

try {
  await main();
} catch (e) {
  console.error('Seed failed:', e instanceof Error ? e.message : String(e));
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
