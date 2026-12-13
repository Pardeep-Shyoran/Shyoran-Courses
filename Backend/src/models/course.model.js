import mongoose from "mongoose";

const VideoSchema = new mongoose.Schema({
  title: { type: String, required: true },
  youtubeId: { type: String, required: true },
  duration: { type: String, default: "" },
  completed: { type: Boolean, default: false },
  watchedAt: { type: Date },
  notes: { type: String, default: "" }, // Video-specific markdown notes
  channelTitle: { type: String, default: "" }
});

const CourseSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  title: { type: String, required: true },
  description: { type: String, default: "" },
  playlistId: { type: String, default: "" },
  thumbnail: { type: String, default: "" },
  channelTitle: { type: String, default: "" },
  videos: [VideoSchema],
  tags: [{ type: String }],
  notes: { type: String, default: "" } // Course-wide notes
}, { timestamps: true });

CourseSchema.index({ user: 1, updatedAt: -1 });
CourseSchema.index({ playlistId: 1 });

export default mongoose.model("Course", CourseSchema);
