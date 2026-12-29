import mongoose from "mongoose";

/**
 * Database-backed tests run only when TEST_MONGO_URI points at a local MongoDB, e.g.
 *   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npx vitest run
 * Each test file gets its own throwaway database, dropped afterwards.
 */
export const TEST_MONGO_URI = process.env.TEST_MONGO_URI || "";

export const hasLocalTestMongo = /^mongodb:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(
  TEST_MONGO_URI
);

export async function connectTestDatabase(name) {
  if (!hasLocalTestMongo) {
    throw new Error("TEST_MONGO_URI must be a local mongodb:// URI without a database name");
  }
  const dbName = `confab_test_${name}_${process.pid}`;
  await mongoose.connect(`${TEST_MONGO_URI.replace(/\/$/, "")}/${dbName}`);
  await mongoose.connection.db.dropDatabase();
  // Build indexes (unique constraints matter for upsert tests). Program declares its
  // `code` index twice, which conflicts on creation; that one failure is harmless here.
  await Promise.allSettled(Object.values(mongoose.models).map((model) => model.init()));
}

export async function clearTestDatabase() {
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
}

export async function disconnectTestDatabase() {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db.dropDatabase();
  }
  await mongoose.disconnect();
}
