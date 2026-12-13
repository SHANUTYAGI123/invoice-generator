const { MongoClient } = require('mongodb');

const URI = process.env.MONGODB_URI || 'mongodb://localhost:27017';
const DB_NAME = process.env.MONGODB_DB || 'invoicer';

let client;
let db;

async function connect() {
  client = new MongoClient(URI);
  await client.connect();
  db = client.db(DB_NAME);
  await Promise.all([
    db.collection('invoices').createIndex({ number: 1 }, { unique: true }),
    db.collection('invoices').createIndex({ status: 1 }),
    db.collection('invoices').createIndex({ created_at: -1 }),
    db.collection('activity').createIndex({ invoice_id: 1 }),
    db.collection('users').createIndex({ email: 1 }, { unique: true }),
    db.collection('sessions').createIndex({ expires_at: 1 }, { expireAfterSeconds: 0 }),
    db.collection('customers').createIndex({ name: 1 }),
    db.collection('counters').createIndex({ key: 1 }, { unique: true }),
  ]);
  return db;
}

const col = (name) => db.collection(name);

function toInvoice(doc) {
  if (!doc) return null;
  const inv = { ...doc };
  inv.id = String(inv._id);
  delete inv._id;
  return inv;
}

async function nextNumber() {
  const year = new Date().getFullYear();
  const prefix = `INV-${year}-`;
  const counter = await col('counters').findOneAndUpdate(
    { key: `invoice-${year}` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  return `${prefix}${String(counter.seq).padStart(4, '0')}`;
}

// helpers used across routes
const invoices = {
  insert: async (inv) => {
    const { insertedId } = await col('invoices').insertOne({ ...inv, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    return toInvoice(await col('invoices').findOne({ _id: insertedId }));
  },
  get: async (id) => toInvoice(await col('invoices').findOne({ _id: safeId(id) })),
  list: async () => (await col('invoices').find({}).sort({ created_at: -1 }).toArray()).map(toInvoice),
  search: async (q, status) => {
    const filter = {};
    const or = [];
    if (q) {
      const rx = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      or.push({ number: rx }, { 'customer.name': rx }, { 'customer.email': rx });
    }
    if (or.length) filter.$or = or;
    if (status) filter.status = status;
    return (await col('invoices').find(filter).sort({ created_at: -1 }).toArray()).map(toInvoice);
  },
  update: async (id, fields) => {
    await col('invoices').updateOne({ _id: safeId(id) }, { $set: { ...fields, updated_at: new Date().toISOString() } });
    return invoices.get(id);
  },
  remove: async (id) => {
    await col('activity').deleteMany({ invoice_id: String(id) });
    return col('invoices').deleteOne({ _id: safeId(id) });
  },
};

function safeId(id) {
  try { return new (require('mongodb').ObjectId)(id); } catch { return id; }
}

module.exports = { connect, col, toInvoice, nextNumber, invoices, safeId };
