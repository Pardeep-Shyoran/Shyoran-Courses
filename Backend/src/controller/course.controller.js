import Course from "../models/course.model.js";
import User from "../models/user.model.js";
import Enrollment from "../models/enrollment.model.js";
import StudyActivity from "../models/studyActivity.model.js";
import Certificate from "../models/certificate.model.js";

// Helpers for Indian Standard Time (IST - Asia/Kolkata) date string formatting
function getISTDateStr(date = new Date()) {
  const d = typeof date === 'string' || typeof date === 'number' ? new Date(date) : date;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(d);
}

function getPrevISTDateStr(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const prev = new Date(Date.UTC(y, m - 1, d - 1));
  return prev.toISOString().split('T')[0];
}

function getISTDayDiff(dateStr1, dateStr2) {
  const [y1, m1, d1] = dateStr1.split('-').map(Number);
  const [y2, m2, d2] = dateStr2.split('-').map(Number);
  const utc1 = Date.UTC(y1, m1 - 1, d1);
  const utc2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((utc2 - utc1) / (1000 * 60 * 60 * 24));
}

function getDatesBetween(startDateStr, endDateStr) {
  const result = [];
  const [y, m, d] = startDateStr.split('-').map(Number);
  const cur = new Date(Date.UTC(y, m - 1, d + 1));
  while (cur.toISOString().split('T')[0] < endDateStr) {
    result.push(cur.toISOString().split('T')[0]);
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return result;
}
import { extractPlaylistId, scrapePlaylist, fetchVideoMeta } from "../utils/youtubeScraper.js";

// Helper function to merge enrollment progress and notes into a course object
function mergeEnrollmentProgress(course, enrollment, userId, user) {
  const byVideoId = new Map();
  const byYoutubeId = new Map();

  for (const vp of enrollment.videoProgress || []) {
    if (vp.videoId) {
      byVideoId.set(vp.videoId.toString(), vp);
    }
    if (vp.youtubeId) {
      byYoutubeId.set(vp.youtubeId, vp);
    }
  }

  const videos = (course.videos || []).map(video => {
    const vidKey = video._id ? video._id.toString() : null;
    const progress =
      (vidKey && byVideoId.get(vidKey)) ||
      (video.youtubeId && byYoutubeId.get(video.youtubeId)) ||
      null;
    return {
      ...video,
      completed: progress ? Boolean(progress.completed) : false,
      watchedAt: progress ? (progress.watchedAt ?? null) : null,
      notes: progress ? (progress.notes ?? "") : ""
    };
  });

  const virtualUser = {
    _id: userId,
    name: user.name,
    email: user.email,
    role: user.role
  };

  return {
    ...course,
    user: virtualUser, // Trick the frontend to treat the student as owner/creator for UI controls
    notes: enrollment.notes || "", // User's course-wide study notes
    videos,
    isEnrolled: true,
    originalCreator: course.user
  };
}

const COURSE_LIST_PROJECTION = "-notes -videos.notes -videos.description";

function isClientMongoError(error) {
  return error?.name === "CastError" || error?.name === "ValidationError";
}

async function recordVideoToggleSideEffects({
  userId,
  courseId,
  videoId,
  isCompletedNow,
  isCourseFullyCompleted
}) {
  const dateStr = getISTDateStr();
  const xpChange = isCompletedNow ? 10 : -10;

  const activityPromise = isCompletedNow
    ? StudyActivity.findOneAndUpdate(
        { user: userId, course: courseId, type: "video_completed", videoId, dateStr },
        { timestamp: new Date() },
        { upsert: true, new: true }
      )
    : StudyActivity.deleteOne({ user: userId, course: courseId, type: "video_completed", videoId });

  const xpPromise = (async () => {
    const updatedUser = await User.findByIdAndUpdate(
      userId,
      { $inc: { xp: xpChange } },
      { new: true, select: "xp" }
    ).lean();
    if (xpChange < 0 && updatedUser && updatedUser.xp < 0) {
      await User.updateOne({ _id: userId, xp: { $lt: 0 } }, { $set: { xp: 0 } });
    }
  })();

  const existingCertPromise = isCourseFullyCompleted
    ? Certificate.findOne({ user: userId, course: courseId }).lean()
    : Promise.resolve(null);

  const [, , existingCert] = await Promise.all([
    activityPromise,
    xpPromise,
    existingCertPromise
  ]);

  if (!isCourseFullyCompleted || existingCert) {
    return null;
  }

  const randStr = Math.random().toString(36).substring(2, 8).toUpperCase();
  const timeStr = Date.now().toString().slice(-4);
  const certificateId = `CERT-${randStr}-${timeStr}`;

  const [earnedCertificate] = await Promise.all([
    Certificate.create({
      user: userId,
      course: courseId,
      certificateId,
      completedAt: new Date(),
      xpAwarded: 250
    }),
    User.findByIdAndUpdate(userId, { $inc: { xp: 250 } })
  ]);

  return earnedCertificate ? earnedCertificate.toObject() : null;
}

// Fetch all courses for the authenticated user
export async function getCourses(req, res) {
  try {
    const userId = req.user._id;
    const userIdStr = userId.toString();

    // Parallelize independent lookups with .lean() and lightweight projections
    const [publicUsers, userOwnedCourses, enrollments] = await Promise.all([
      User.find({ role: { $in: ["admin", "mentor"] } }).select("_id").lean(),
      Course.find({ user: userId })
        .select(COURSE_LIST_PROJECTION)
        .populate("user", "name email role")
        .lean(),
      Enrollment.find({ user: userId })
        .select("-notes -videoProgress.notes")
        .populate({
          path: "course",
          select: COURSE_LIST_PROJECTION,
          populate: {
            path: "user",
            select: "name email role"
          }
        })
        .lean()
    ]);

    const otherPublicUserIds = publicUsers
      .map(u => u._id)
      .filter(id => id.toString() !== userIdStr);

    const publicCourses = otherPublicUserIds.length > 0
      ? await Course.find({ user: { $in: otherPublicUserIds } })
          .select(COURSE_LIST_PROJECTION)
          .populate("user", "name email role")
          .lean()
      : [];

    // Construct virtual courses from enrollments
    const enrolledCourses = enrollments
      .map(enrollment => {
        if (!enrollment.course) return null;
        return mergeEnrollmentProgress(enrollment.course, enrollment, userId, req.user);
      })
      .filter(Boolean);

    // Deduplicate and combine courses
    const result = [];
    const seenLibrary = new Set();

    // Add public courses for Explore Catalog (already filtered out userId above)
    for (const c of publicCourses) {
      result.push(c);
    }

    // Add user owned courses (custom courses) for My Library
    for (const c of userOwnedCourses) {
      result.push(c);
      seenLibrary.add(c._id.toString());
    }

    // Add enrolled courses for My Library
    for (const c of enrolledCourses) {
      if (!seenLibrary.has(c._id.toString())) {
        result.push(c);
        seenLibrary.add(c._id.toString());
      }
    }

    res.json(result);
  } catch (error) {
    res.status(500).json({ message: "Failed to retrieve courses", error: error.message });
  }
}

// Fetch a single course by ID
export async function getCourseById(req, res, next) {
  try {
    const courseId = req.params.id;
    const userId = req.user._id;

    const [course, enrollment] = await Promise.all([
      Course.findById(courseId).populate("user", "name email role").lean(),
      Enrollment.findOne({ user: userId, course: courseId }).lean()
    ]);

    if (!course) {
      return res.status(404).json({ message: "Course not found" });
    }

    if (enrollment) {
      const mergedCourse = mergeEnrollmentProgress(course, enrollment, userId, req.user);
      return res.json(mergedCourse);
    }

    // Check if the current user owns it, or if it is a public course created by admin/mentor
    const isOwner = course.user && course.user._id.toString() === userId.toString();
    const isPublic = course.user && ["admin", "mentor"].includes(course.user.role);

    if (!isOwner && !isPublic) {
      return res.status(403).json({ message: "Unauthorized access to this course" });
    }

    res.json(course);
  } catch (error) {
    if (isClientMongoError(error)) return next(error);
    res.status(500).json({ message: "Failed to retrieve course details", error: error.message });
  }
}

// Create a new course (manual entry or saving a previewed import)
export async function createCourse(req, res) {
  try {
    const { title, description, playlistId, thumbnail, videos, tags, notes } = req.body;

    if (!title) {
      return res.status(400).json({ message: "Course title is required" });
    }

    const courseData = {
      user: req.user._id,
      title,
      description: description || "",
      playlistId: playlistId || "",
      thumbnail: thumbnail || `https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=600&auto=format&fit=crop&q=60`,
      videos: videos || [],
      tags: tags || [],
      notes: notes || ""
    };

    const newCourse = new Course(courseData);
    await newCourse.save();
    res.status(201).json(newCourse);
  } catch (error) {
    res.status(500).json({ message: "Failed to create course", error: error.message });
  }
}

// Scrape YouTube playlist metadata and video lists for previewing before save
export async function importPlaylistPreview(req, res) {
  try {
    const { url } = req.body;
    if (!url) {
      return res.status(400).json({ message: "YouTube Playlist URL or ID is required" });
    }

    const playlistId = extractPlaylistId(url);
    if (!playlistId) {
      return res.status(400).json({ message: "Invalid YouTube Playlist URL or ID" });
    }

    const scrapedData = await scrapePlaylist(playlistId);
    res.json(scrapedData);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
}

// Update general course details (title, description, tags, notes)
export async function updateCourse(req, res, next) {
  try {
    const { title, description, tags, notes, videos } = req.body;
    // Settings changes are restricted to the creator/owner of the course
    const course = await Course.findOne({ _id: req.params.id, user: req.user._id });

    if (!course) {
      return res.status(404).json({ message: "Course not found or unauthorized to update course settings" });
    }

    if (title !== undefined) course.title = title;
    if (description !== undefined) course.description = description;
    if (tags !== undefined) course.tags = tags;
    if (notes !== undefined) course.notes = notes;
    if (videos !== undefined) course.videos = videos;

    await course.save();
    res.json(course);
  } catch (error) {
    if (isClientMongoError(error)) return next(error);
    res.status(500).json({ message: "Failed to update course", error: error.message });
  }
}

// Delete a course
export async function deleteCourse(req, res, next) {
  try {
    const courseId = req.params.id;
    const userId = req.user._id;

    // Check if the user is enrolled in this course, delete enrollment if so
    const enrollment = await Enrollment.findOneAndDelete({ user: userId, course: courseId });
    if (enrollment) {
      return res.json({ message: "Enrollment successfully removed", id: courseId });
    }

    // Otherwise, check if user is creator and delete original course
    const course = await Course.findOneAndDelete({ _id: courseId, user: userId });
    if (!course) {
      return res.status(404).json({ message: "Course not found or unauthorized to delete" });
    }
    res.json({ message: "Course successfully deleted", id: courseId });
  } catch (error) {
    if (isClientMongoError(error)) return next(error);
    res.status(500).json({ message: "Failed to delete course", error: error.message });
  }
}

// Toggle completion status of a video in a course
export async function toggleVideoCompleted(req, res, next) {
  try {
    const { id: courseId, videoId } = req.params;
    const userId = req.user._id;

    // Parallelize initial enrollment & course lookups
    const [enrollment, courseDoc] = await Promise.all([
      Enrollment.findOne({ user: userId, course: courseId }),
      Course.findById(courseId).populate("user", "name email role")
    ]);

    if (enrollment) {
      if (!courseDoc) {
        return res.status(404).json({ message: "Course not found" });
      }

      const course = courseDoc.toObject();
      const video = (course.videos || []).find(v => v._id.toString() === videoId);
      if (!video) {
        return res.status(404).json({ message: "Video not found in this course" });
      }

      const vp = (enrollment.videoProgress || []).find(p => p.videoId.toString() === videoId);
      let isCompletedNow = false;
      if (vp) {
        vp.completed = !vp.completed;
        vp.watchedAt = vp.completed ? new Date() : null;
        isCompletedNow = vp.completed;
      } else {
        enrollment.videoProgress.push({
          videoId: video._id,
          youtubeId: video.youtubeId,
          completed: true,
          watchedAt: new Date(),
          notes: ""
        });
        isCompletedNow = true;
      }

      await enrollment.save();

      const totalVideos = (course.videos || []).length;
      const completedVideos = (enrollment.videoProgress || []).filter(p => p.completed).length;
      const isCourseFullyCompleted = totalVideos > 0 && completedVideos === totalVideos;

      const earnedCertificate = await recordVideoToggleSideEffects({
        userId,
        courseId,
        videoId,
        isCompletedNow,
        isCourseFullyCompleted
      });

      const mergedCourse = mergeEnrollmentProgress(course, enrollment.toObject(), userId, req.user);
      return res.json({
        ...mergedCourse,
        earnedCertificate
      });
    }

    // Not enrolled: verify user owns the course
    const ownerId = courseDoc?.user?._id?.toString() || courseDoc?.user?.toString();
    if (!courseDoc || ownerId !== userId.toString()) {
      return res.status(404).json({ message: "Course not found or unauthorized" });
    }

    const video = courseDoc.videos.id(videoId);
    if (!video) {
      return res.status(404).json({ message: "Video not found in this course" });
    }

    video.completed = !video.completed;
    video.watchedAt = video.completed ? new Date() : null;
    const isCompletedNow = video.completed;

    // Preserve populated user object across save() to avoid redundant Course.findById query
    const populatedUser = courseDoc.user && courseDoc.user._id
      ? {
          _id: courseDoc.user._id,
          name: courseDoc.user.name,
          email: courseDoc.user.email,
          role: courseDoc.user.role
        }
      : {
          _id: req.user._id,
          name: req.user.name,
          email: req.user.email,
          role: req.user.role
        };

    await courseDoc.save();

    const totalVideos = (courseDoc.videos || []).length;
    const completedVideos = (courseDoc.videos || []).filter(v => v.completed).length;
    const isCourseFullyCompleted = totalVideos > 0 && completedVideos === totalVideos;

    const earnedCertificate = await recordVideoToggleSideEffects({
      userId,
      courseId,
      videoId,
      isCompletedNow,
      isCourseFullyCompleted
    });

    const courseObj = courseDoc.toObject();
    courseObj.user = populatedUser;

    res.json({
      ...courseObj,
      earnedCertificate
    });
  } catch (error) {
    if (isClientMongoError(error)) return next(error);
    res.status(500).json({ message: "Failed to toggle video status", error: error.message });
  }
}

// Update notes for a specific video in a course
export async function updateVideoNotes(req, res, next) {
  try {
    const { id: courseId, videoId } = req.params;
    const { notes } = req.body;
    const userId = req.user._id;

    // Parallelize initial enrollment & course lookups
    const [enrollment, courseDoc] = await Promise.all([
      Enrollment.findOne({ user: userId, course: courseId }),
      Course.findById(courseId).populate("user", "name email role")
    ]);

    if (enrollment) {
      if (!courseDoc) {
        return res.status(404).json({ message: "Course not found" });
      }

      const course = courseDoc.toObject();
      const video = (course.videos || []).find(v => v._id.toString() === videoId);
      if (!video) {
        return res.status(404).json({ message: "Video not found in this course" });
      }

      const vp = (enrollment.videoProgress || []).find(p => p.videoId.toString() === videoId);
      if (vp) {
        vp.notes = notes || "";
      } else {
        enrollment.videoProgress.push({
          videoId: video._id,
          youtubeId: video.youtubeId,
          completed: false,
          watchedAt: null,
          notes: notes || ""
        });
      }

      await enrollment.save();

      // Log study activity
      if (notes && notes.trim().length > 0) {
        const dateStr = getISTDateStr();
        await StudyActivity.findOneAndUpdate(
          { user: userId, course: courseId, type: "notes_updated", videoId, dateStr },
          { timestamp: new Date() },
          { upsert: true, new: true }
        );
      }

      const mergedCourse = mergeEnrollmentProgress(course, enrollment.toObject(), userId, req.user);
      return res.json(mergedCourse);
    }

    // Not enrolled: verify user owns the course
    const ownerId = courseDoc?.user?._id?.toString() || courseDoc?.user?.toString();
    if (!courseDoc || ownerId !== userId.toString()) {
      return res.status(404).json({ message: "Course not found or unauthorized" });
    }

    const video = courseDoc.videos.id(videoId);
    if (!video) {
      return res.status(404).json({ message: "Video not found in this course" });
    }

    const populatedUser = courseDoc.user && courseDoc.user._id
      ? {
          _id: courseDoc.user._id,
          name: courseDoc.user.name,
          email: courseDoc.user.email,
          role: courseDoc.user.role
        }
      : {
          _id: req.user._id,
          name: req.user.name,
          email: req.user.email,
          role: req.user.role
        };

    video.notes = notes || "";
    await courseDoc.save();

    // Log study activity
    if (notes && notes.trim().length > 0) {
      const dateStr = getISTDateStr();
      await StudyActivity.findOneAndUpdate(
        { user: userId, course: courseId, type: "notes_updated", videoId, dateStr },
        { timestamp: new Date() },
        { upsert: true, new: true }
      );
    }

    const courseObj = courseDoc.toObject();
    courseObj.user = populatedUser;
    res.json(courseObj);
  } catch (error) {
    if (isClientMongoError(error)) return next(error);
    res.status(500).json({ message: "Failed to update video notes", error: error.message });
  }
}

// Fetch public courses (accessible by guest users)
export async function getPublicCourses(req, res) {
  try {
    const publicUsers = await User.find({ role: { $in: ["admin", "mentor"] } }).select("_id").lean();
    const publicUserIds = publicUsers.map(u => u._id);

    const courses = publicUserIds.length > 0
      ? await Course.find({ user: { $in: publicUserIds } })
          .select(COURSE_LIST_PROJECTION)
          .populate("user", "name email role")
          .sort({ updatedAt: -1 })
          .lean()
      : [];

    res.json(courses);
  } catch (error) {
    res.status(500).json({ message: "Failed to retrieve public courses", error: error.message });
  }
}

// Enroll a student in a public course
export async function enrollCourse(req, res, next) {
  try {
    const courseId = req.params.id;
    const userId = req.user._id;

    const [originalCourse, existingEnrollment] = await Promise.all([
      Course.findById(courseId).populate("user", "name email role").lean(),
      Enrollment.findOne({ user: userId, course: courseId }).lean()
    ]);

    if (!originalCourse) {
      return res.status(404).json({ message: "Course not found" });
    }

    // Verify creator is admin or mentor
    if (!originalCourse.user) {
      return res.status(400).json({ message: "Course creator not found or inactive" });
    }

    if (!["admin", "mentor"].includes(originalCourse.user.role)) {
      return res.status(403).json({ message: "Only courses created by mentors or admins can be enrolled" });
    }

    if (existingEnrollment) {
      const enrolledCourse = mergeEnrollmentProgress(originalCourse, existingEnrollment, userId, req.user);
      return res.status(200).json({
        message: "Already enrolled",
        course: enrolledCourse,
        alreadyEnrolled: true
      });
    }

    // Create new enrollment
    const enrollment = new Enrollment({
      user: userId,
      course: courseId,
      videoProgress: []
    });
    await enrollment.save();

    const enrolledCourse = mergeEnrollmentProgress(originalCourse, enrollment.toObject(), userId, req.user);

    res.status(201).json({
      message: "Successfully enrolled in course",
      course: enrolledCourse
    });
  } catch (error) {
    if (isClientMongoError(error)) return next(error);
    res.status(500).json({ message: "Failed to enroll in course", error: error.message });
  }
}

// Refresh/sync the course's playlist videos from YouTube
export async function refreshCoursePlaylist(req, res, next) {
  try {
    const courseId = req.params.id;
    const userId = req.user._id;

    const [course, enrollment] = await Promise.all([
      Course.findById(courseId).populate("user", "name email role"),
      Enrollment.findOne({ user: userId, course: courseId }).lean()
    ]);

    if (!course) {
      return res.status(404).json({ message: "Course not found" });
    }

    if (!course.playlistId) {
      return res.status(400).json({ message: "This course is not linked to a YouTube playlist" });
    }

    const ownerId = course.user?._id?.toString() || course.user?.toString();
    const isOwner = ownerId === userId.toString();

    if (!isOwner && !enrollment) {
      return res.status(403).json({ message: "Unauthorized to refresh this course" });
    }

    // Scrape the latest playlist details from YouTube
    const scrapedData = await scrapePlaylist(course.playlistId);
    const scrapedVideos = scrapedData.videos || [];

    // Map existing videos by youtubeId to preserve IDs and progress
    const existingVideosMap = new Map();
    for (const v of course.videos) {
      existingVideosMap.set(v.youtubeId, v);
    }

    const updatedVideos = [];
    for (const sv of scrapedVideos) {
      const existing = existingVideosMap.get(sv.youtubeId);
      if (existing) {
        // Update details but keep subdocument object & progress
        existing.title = sv.title;
        existing.duration = sv.duration;
        if (sv.publishedAt) existing.publishedAt = sv.publishedAt;
        if (sv.channelTitle) existing.channelTitle = sv.channelTitle;
        if (sv.viewCount) existing.viewCount = sv.viewCount;
        if (sv.description) existing.description = sv.description;
        updatedVideos.push(existing);
      } else {
        // New video found in the playlist
        updatedVideos.push({
          title: sv.title,
          youtubeId: sv.youtubeId,
          duration: sv.duration,
          publishedAt: sv.publishedAt || null,
          channelTitle: sv.channelTitle || "",
          viewCount: sv.viewCount || "",
          description: sv.description || "",
          completed: false,
          notes: ""
        });
      }
    }

    const populatedUser = course.user && course.user._id
      ? {
          _id: course.user._id,
          name: course.user.name,
          email: course.user.email,
          role: course.user.role
        }
      : {
          _id: req.user._id,
          name: req.user.name,
          email: req.user.email,
          role: req.user.role
        };

    // Update course level details if scraped and sync videos array
    if (scrapedData.title) course.title = scrapedData.title;
    if (scrapedData.description) course.description = scrapedData.description;
    if (scrapedData.thumbnail) course.thumbnail = scrapedData.thumbnail;
    course.videos = updatedVideos;

    await course.save();

    const freshCourse = course.toObject();
    freshCourse.user = populatedUser;

    if (enrollment) {
      const mergedCourse = mergeEnrollmentProgress(freshCourse, enrollment, userId, req.user);
      return res.json(mergedCourse);
    }

    res.json(freshCourse);
  } catch (error) {
    if (isClientMongoError(error)) return next(error);
    res.status(500).json({ message: "Failed to refresh playlist", error: error.message });
  }
}


// Fetch consistency study stats (streak, heatmap)
export async function getStudyTrackerStats(req, res) {
  try {
    const userId = req.user._id;
    const clientTodayStr = req.query.today || getISTDateStr();

    // 1. Fetch activities directly first (avoids an extra countDocuments query for active users)
    let activities = await StudyActivity.find({ user: userId })
      .select("dateStr timestamp")
      .sort({ timestamp: 1 })
      .lean();

    // 2. Dynamic backfill only if user has 0 activities
    if (activities.length === 0) {
      const [enrollments, ownedCourses] = await Promise.all([
        Enrollment.find({ user: userId })
          .select("course videoProgress.completed videoProgress.watchedAt videoProgress.videoId")
          .lean(),
        Course.find({ user: userId })
          .select("videos._id videos.completed videos.watchedAt")
          .lean()
      ]);

      const activitiesToCreate = [];

      for (const enrollment of enrollments) {
        for (const vp of enrollment.videoProgress || []) {
          if (vp.completed && vp.watchedAt) {
            activitiesToCreate.push({
              user: userId,
              course: enrollment.course,
              type: "video_completed",
              videoId: vp.videoId,
              dateStr: getISTDateStr(vp.watchedAt),
              timestamp: vp.watchedAt
            });
          }
        }
      }

      for (const course of ownedCourses) {
        for (const video of course.videos || []) {
          if (video.completed && video.watchedAt) {
            activitiesToCreate.push({
              user: userId,
              course: course._id,
              type: "video_completed",
              videoId: video._id,
              dateStr: getISTDateStr(video.watchedAt),
              timestamp: video.watchedAt
            });
          }
        }
      }

      if (activitiesToCreate.length > 0) {
        try {
          await StudyActivity.insertMany(activitiesToCreate, { ordered: false });
        } catch (err) {
          // Ignore duplicates
        }
        activities = await StudyActivity.find({ user: userId })
          .select("dateStr timestamp")
          .sort({ timestamp: 1 })
          .lean();
      }
    }

    // 3. Compute counts by date
    const dateCounts = {};
    const activeDatesSet = new Set();
    activities.forEach(act => {
      const dStr = act.dateStr;
      dateCounts[dStr] = (dateCounts[dStr] || 0) + 1;
      activeDatesSet.add(dStr);
    });

    // 4. Compute streak details (longest and current) with 2-Day Streak Extension (Grace Window)
    const MAX_GRACE_DAYS = 2; // Up to 2 missed consecutive days tolerated without resetting streak
    const sortedDates = Array.from(activeDatesSet).sort(); // Ascending "YYYY-MM-DD"

    let longestStreak = 0;
    let currentRun = 0;
    let prevDateStr = null;

    for (const dateStr of sortedDates) {
      if (!prevDateStr) {
        currentRun = 1;
      } else {
        const diffDays = getISTDayDiff(prevDateStr, dateStr);
        // diffDays === 1: consecutive days (0 missed)
        // diffDays === 2: 1 day missed (bridged by extension)
        // diffDays === 3: 2 days missed (bridged by extension)
        if (diffDays <= MAX_GRACE_DAYS + 1) {
          currentRun++;
        } else {
          longestStreak = Math.max(longestStreak, currentRun);
          currentRun = 1;
        }
      }
      prevDateStr = dateStr;
    }
    longestStreak = Math.max(longestStreak, currentRun);

    // Current streak & streak extension diagnostics relative to clientTodayStr (IST midnight boundaries)
    let currentStreak = 0;
    let isGraceActive = false;
    let graceDaysUsed = 0;
    let streakStatus = "inactive"; // "active" | "pending" | "grace" | "broken" | "inactive"
    const frozenDates = [];

    if (sortedDates.length > 0) {
      const lastActiveDate = sortedDates[sortedDates.length - 1];
      const daysSinceLastActive = getISTDayDiff(lastActiveDate, clientTodayStr);

      if (daysSinceLastActive <= 0) {
        // Studied today (or client clock boundary ahead)
        streakStatus = "active";
        isGraceActive = false;
        graceDaysUsed = 0;
      } else if (daysSinceLastActive === 1) {
        // Studied yesterday, today is pending
        streakStatus = "pending";
        isGraceActive = false;
        graceDaysUsed = 0;
      } else if (daysSinceLastActive <= MAX_GRACE_DAYS + 1) {
        // Missed 1 or 2 days, within the 2-day grace window!
        streakStatus = "grace";
        isGraceActive = true;
        graceDaysUsed = daysSinceLastActive - 1; // 1 or 2 missed days
        // Collect current missed days leading up to today
        const missedLeadingDates = getDatesBetween(lastActiveDate, clientTodayStr);
        frozenDates.push(...missedLeadingDates);
      } else {
        // Exceeded 2 missed days -> streak broken
        streakStatus = "broken";
        isGraceActive = false;
        graceDaysUsed = 0;
      }

      // If within grace window or actively studying, calculate backward chain
      if (daysSinceLastActive <= MAX_GRACE_DAYS + 1) {
        currentStreak = 1;
        let currCheck = lastActiveDate;

        for (let i = sortedDates.length - 2; i >= 0; i--) {
          const prevStudyDate = sortedDates[i];
          const gap = getISTDayDiff(prevStudyDate, currCheck);

          if (gap <= MAX_GRACE_DAYS + 1) {
            currentStreak++;
            // Collect any internal bridged missed dates
            if (gap > 1) {
              const internalMissed = getDatesBetween(prevStudyDate, currCheck);
              frozenDates.push(...internalMissed);
            }
            currCheck = prevStudyDate;
          } else {
            // Gap in past was > 2 missed days; streak starts from currCheck
            break;
          }
        }
      }
    }

    // Sort and deduplicate frozen dates
    const uniqueFrozenDates = Array.from(new Set(frozenDates)).sort();
    const graceDaysRemaining = Math.max(0, MAX_GRACE_DAYS - graceDaysUsed);

    res.json({
      heatmap: dateCounts,
      currentStreak,
      longestStreak,
      totalActivities: activities.length,
      streakExtension: {
        isGraceActive,
        graceDaysUsed,
        graceDaysRemaining,
        maxGraceDays: MAX_GRACE_DAYS,
        status: streakStatus,
        lastActiveDate: sortedDates.length > 0 ? sortedDates[sortedDates.length - 1] : null,
        frozenDates: uniqueFrozenDates
      }
    });
  } catch (error) {
    res.status(500).json({ message: "Failed to load study tracker stats", error: error.message });
  }
}

// Fetch single video details (upload date, channel, views, description, etc.) on demand
export async function getVideoDetails(req, res) {
  try {
    const { youtubeId } = req.params;
    if (!youtubeId) {
      return res.status(400).json({ message: "YouTube video ID is required" });
    }

    const meta = await fetchVideoMeta(youtubeId);
    if (!meta) {
      return res.status(404).json({ message: "Video metadata not found" });
    }

    // Proactively persist details if user is viewing a course with this video and fields are missing
    const { courseId } = req.query;
    if (courseId && (meta.publishedAt || meta.channelTitle)) {
      try {
        const updateFields = {};
        if (meta.publishedAt) updateFields["videos.$.publishedAt"] = meta.publishedAt;
        if (meta.channelTitle) updateFields["videos.$.channelTitle"] = meta.channelTitle;
        if (meta.viewCount) updateFields["videos.$.viewCount"] = meta.viewCount;
        if (meta.description) updateFields["videos.$.description"] = meta.description;

        await Course.updateOne(
          { _id: courseId, "videos.youtubeId": youtubeId },
          { $set: updateFields }
        );
      } catch (err) {
        // Non-blocking update failure
      }
    }

    res.json(meta);
  } catch (error) {
    res.status(500).json({ message: "Failed to fetch video details", error: error.message });
  }
}

