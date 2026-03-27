#!/usr/bin/env node
const Database = require("better-sqlite3");
console.log("Testing sqlite-vec loading...");

let sqliteVecModule;
try {
  sqliteVecModule = require("sqlite-vec");
  console.log("sqlite-vec imported successfully:", Object.keys(sqliteVecModule));
} catch (e) {
  console.error("Failed to import sqlite-vec:", e);
  process.exit(1);
}

const db = new Database(':memory:');
console.log("Created in-memory database");

try {
  if (sqliteVecModule && typeof sqliteVecModule.load === 'function') {
    sqliteVecModule.load(db);
    console.log("Extension loaded successfully");
  } else {
    console.log("load function not found:", typeof sqliteVecModule.load);
  }
} catch (e) {
  console.error("Failed to load extension:", e);
  process.exit(1);
}

try {
  db.exec(`
    CREATE VIRTUAL TABLE vec_embeddings USING vec(
      evidence_id INTEGER PRIMARY KEY,
      embedding float[384]
    );
  `);
  console.log("vec_embeddings table created successfully");
} catch (e) {
  console.error("Failed to create vec_embeddings:", e);
  process.exit(1);
}

console.log("All tests passed! sqlite-vec is working.");
db.close();
