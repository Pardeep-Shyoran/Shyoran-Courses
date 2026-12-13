import config from "../config/config.js";
import mongoose from "mongoose";

async function connectDB() {
  if (!config.MONGO_URI) {
    console.error("Fatal: MONGO_URI is not defined");
    process.exit(1);
  }

  try {
    await mongoose.connect(config.MONGO_URI, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    });
    console.log("Connected to the Database");
  } catch (err) {
    console.error("Fatal: Error connecting to database", err);
    process.exit(1);
  }
}

export default connectDB;
