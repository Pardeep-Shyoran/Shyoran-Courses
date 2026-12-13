import express from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import compression from "./middleware/compression.js";
import authRoutes from "./routes/auth.routes.js";
import courseRoutes from "./routes/course.routes.js";
import aiRoutes from "./routes/ai.routes.js";
import todoRoutes from "./routes/todo.routes.js";
import certificateRoutes from "./routes/certificate.routes.js";
import timetableRoutes from "./routes/timetable.routes.js";
import analyticsRoutes from "./routes/analytics.routes.js";
import channelRoutes from "./routes/channel.routes.js";

const App = express();


App.set("trust proxy", 1);

App.use(cors({
  origin: true,
  credentials: true
}));

App.use(compression());
App.use(cookieParser());
App.use(express.json({ limit: "1mb" }));

// Cache-Control policies for semi-static catalog & preset endpoints
App.use("/api/courses/public", (req, res, next) => {
  if (req.method === "GET") {
    res.set("Cache-Control", "public, max-age=60, stale-while-revalidate=300");
  }
  next();
});

App.use("/api/channels/presets", (req, res, next) => {
  if (req.method === "GET") {
    res.set("Cache-Control", "private, max-age=60");
  }
  next();
});

App.use("/api/auth", authRoutes);
App.use("/api/courses", courseRoutes);
App.use("/api/ai", aiRoutes);
App.use("/api/todos", todoRoutes);
App.use("/api/certificates", certificateRoutes);
App.use("/api/timetable", timetableRoutes);
App.use("/api/analytics", analyticsRoutes);
App.use("/api/channels", channelRoutes);


// Basic health endpoint for uptime/keep-alive pings
App.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'backend-service', timestamp: new Date().toISOString() });
});

// 404 handler for unmatched routes
App.use((req, res) => {
  res.status(404).json({ message: `Route ${req.method} ${req.originalUrl} not found` });
});

// Global error middleware
App.use((err, _req, res, _next) => {
  if (err?.name === "CastError") {
    return res.status(400).json({ message: `Invalid ${err.path || "resource"} ID` });
  }

  if (err?.name === "ValidationError") {
    const details = err.errors
      ? Object.values(err.errors).map((e) => e.message).join(", ")
      : err.message;
    return res.status(400).json({ message: details || "Validation error" });
  }

  if (err?.type === "entity.too.large") {
    return res.status(413).json({ message: "Request payload exceeds 1MB limit" });
  }

  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({ message: "Invalid JSON payload" });
  }

  const statusCode = err?.status || err?.statusCode || 500;
  res.status(statusCode).json({
    message: err?.message || "Internal server error"
  });
});

export default App;
