const getApiBaseUrl = () => {
  const url = import.meta.env.VITE_API_URL || 'http://localhost:3000/api';
  return url.endsWith('/api') || url.endsWith('/api/')
    ? url
    : `${url.replace(/\/$/, '')}/api`;
};

const API_BASE = getApiBaseUrl();
const DEFAULT_TIMEOUT_MS = 25000;
const LONG_TIMEOUT_MS = 60000;
const GET_CACHE_TTL_MS = 15000;
const MAX_CACHE_ENTRIES = 100;

const inflightGets = new Map();
const responseCache = new Map();
let cacheGeneration = 0;

export function clearApiCache() {
  cacheGeneration += 1;
  responseCache.clear();
  inflightGets.clear();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('api:cache-invalidated'));
  }
}

function setCachedResponse(key, data, ttlMs) {
  if (ttlMs <= 0) return;
  if (responseCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = responseCache.keys().next().value;
    if (oldestKey !== undefined) {
      responseCache.delete(oldestKey);
    }
  }
  responseCache.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

async function request(
  path,
  {
    method = 'GET',
    body,
    headers = {},
    timeout = DEFAULT_TIMEOUT_MS,
    cacheTtl = GET_CACHE_TTL_MS,
    skipCache = false,
  } = {}
) {
  const upperMethod = method.toUpperCase();
  const token = localStorage.getItem('token');
  const cacheKey = `${token || 'anon'}:${path}`;

  if (upperMethod === 'GET' && !skipCache) {
    const cached = responseCache.get(cacheKey);
    if (cached) {
      if (cached.expiresAt > Date.now()) {
        return cached.data;
      }
      responseCache.delete(cacheKey);
    }

    if (inflightGets.has(cacheKey)) {
      return inflightGets.get(cacheKey);
    }
  }

  // Invalidate cached GET responses when a mutation occurs so subsequent reads stay fresh
  if (upperMethod !== 'GET') {
    clearApiCache();
  }

  const requestGen = cacheGeneration;
  let promise;

  const execute = async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeout);

    const authHeaders = {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    };

    try {
      const res = await fetch(`${API_BASE}${path}`, {
        method: upperMethod,
        headers: authHeaders,
        credentials: 'include',
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const data = await res.json().catch(() => ({}));

      if (res.status === 401) {
        localStorage.removeItem('token');
        clearApiCache();
        window.dispatchEvent(new Event('auth:logout'));
      }

      if (!res.ok) {
        const message = data?.message || 'Request failed';
        throw new Error(message);
      }

      if (upperMethod === 'GET' && !skipCache && requestGen === cacheGeneration) {
        setCachedResponse(cacheKey, data, cacheTtl);
      }

      return data;
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error('Request timed out. Please try again.');
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
      if (upperMethod === 'GET' && inflightGets.get(cacheKey) === promise) {
        inflightGets.delete(cacheKey);
      }
    }
  };

  if (upperMethod === 'GET' && !skipCache) {
    promise = execute();
    inflightGets.set(cacheKey, promise);
    return promise;
  }

  return execute();
}

export async function loginUser(payload) {
  clearApiCache();
  const data = await request('/auth/login', { method: 'POST', body: payload });
  if (data?.token) {
    localStorage.setItem('token', data.token);
  }
  return data;
}

export async function registerUser(payload) {
  clearApiCache();
  const data = await request('/auth/register', { method: 'POST', body: payload });
  if (data?.token) {
    localStorage.setItem('token', data.token);
  }
  return data;
}

export async function logoutUser() {
  localStorage.removeItem('token');
  clearApiCache();
  return request('/auth/logout', { method: 'POST' });
}

// Course endpoints
export function getCourses() {
  return request('/courses');
}

export function getPublicCourses() {
  return request('/courses/public', { cacheTtl: 30000 });
}

export function enrollInCourse(id) {
  return request(`/courses/${id}/enroll`, { method: 'POST' });
}

export function getCourseById(id) {
  return request(`/courses/${id}`);
}

export function createCourse(payload) {
  return request('/courses', { method: 'POST', body: payload, timeout: LONG_TIMEOUT_MS });
}

export function importPlaylistPreview(url) {
  return request('/courses/import-playlist', {
    method: 'POST',
    body: { url },
    timeout: LONG_TIMEOUT_MS,
  });
}

export function updateCourse(id, payload) {
  return request(`/courses/${id}`, { method: 'PUT', body: payload });
}

export function deleteCourse(id) {
  return request(`/courses/${id}`, { method: 'DELETE' });
}

export function refreshCoursePlaylist(id) {
  return request(`/courses/${id}/refresh`, { method: 'POST', timeout: LONG_TIMEOUT_MS });
}

export function toggleVideoCompleted(courseId, videoId) {
  return request(`/courses/${courseId}/videos/${videoId}/toggle`, { method: 'PATCH' });
}

export function getVideoDetails(youtubeId, courseId = '') {
  const query = courseId ? `?courseId=${courseId}` : '';
  return request(`/courses/video-details/${youtubeId}${query}`);
}

export function updateVideoNotes(courseId, videoId, notes) {
  return request(`/courses/${courseId}/videos/${videoId}/notes`, {
    method: 'PATCH',
    body: { notes },
  });
}

export function updateProfile(payload) {
  return request('/auth/profile', { method: 'PUT', body: payload });
}

export function getUserProfile() {
  return request('/auth/me');
}

// AI Assistant endpoints
export function getVideoSummary(videoId, payload) {
  return request(`/ai/video/${videoId}/summary`, {
    method: 'POST',
    body: payload,
    timeout: LONG_TIMEOUT_MS,
  });
}

export function chatWithAITutor(videoId, payload) {
  return request(`/ai/video/${videoId}/chat`, {
    method: 'POST',
    body: payload,
    timeout: LONG_TIMEOUT_MS,
  });
}

export function getVideoFlashcards(videoId, payload) {
  return request(`/ai/video/${videoId}/flashcards`, {
    method: 'POST',
    body: payload,
    timeout: LONG_TIMEOUT_MS,
  });
}

export function getVideoQuiz(videoId, payload) {
  return request(`/ai/video/${videoId}/quiz`, {
    method: 'POST',
    body: payload,
    timeout: LONG_TIMEOUT_MS,
  });
}

// Consistency Heatmap & Study Tracker endpoints
export function getStudyTrackerStats(todayStr) {
  return request(`/courses/stats/study-tracker?today=${todayStr}`);
}

// Certificate endpoints
export function getUserCertificates() {
  return request('/certificates');
}

export function getCertificateById(id) {
  return request(`/certificates/${id}`);
}

// Todo List endpoints
export function getTodos() {
  return request('/todos');
}

export function createTodo(text) {
  return request('/todos', { method: 'POST', body: { text } });
}

export function toggleTodo(id) {
  return request(`/todos/${id}/toggle`, { method: 'PATCH' });
}

export function deleteTodo(id) {
  return request(`/todos/${id}`, { method: 'DELETE' });
}

// Timetable endpoints
export function getTimetable() {
  return request('/timetable');
}

export function createTimetableSlot(payload) {
  return request('/timetable', { method: 'POST', body: payload });
}

export function updateTimetableSlot(id, payload) {
  return request(`/timetable/${id}`, { method: 'PUT', body: payload });
}

export function deleteTimetableSlot(id) {
  return request(`/timetable/${id}`, { method: 'DELETE' });
}

export function toggleTimetableSlotDate(id, dateStr) {
  return request(`/timetable/${id}/toggle`, { method: 'PATCH', body: { dateStr } });
}

// Analytics & Insights endpoints
export function getLearningAnalytics() {
  return request('/analytics');
}

export function getAIStudyInsights() {
  return request('/analytics/ai-insights', { timeout: LONG_TIMEOUT_MS });
}

// Student YouTube Channels & Feeds endpoints
export function getUserChannels(category) {
  const query = category ? `?category=${category}` : '';
  return request(`/channels${query}`);
}

export function addChannel(payload) {
  return request('/channels', { method: 'POST', body: payload });
}

export function updateChannel(id, payload) {
  return request(`/channels/${id}`, { method: 'PUT', body: payload });
}

export function deleteChannel(id) {
  return request(`/channels/${id}`, { method: 'DELETE' });
}

export function getChannelFeed(category, channelIdOrLimit = null, videoType = null, limit = 50) {
  const params = new URLSearchParams();
  let actualChannelId = channelIdOrLimit;
  let actualLimit = limit;

  // If second arg is a number, treat as limit (e.g. getChannelFeed('all', 6))
  if (typeof channelIdOrLimit === 'number') {
    actualLimit = channelIdOrLimit;
    actualChannelId = null;
  }

  if (actualChannelId) params.set('channelId', actualChannelId);
  else if (category && category !== 'all') params.set('category', category);
  if (videoType && videoType !== 'all') params.set('videoType', videoType);
  if (actualLimit) params.set('limit', actualLimit);
  const queryString = params.toString() ? `?${params.toString()}` : '';
  return request(`/channels/feed${queryString}`);
}

export function getChannelPresets() {
  return request('/channels/presets', { cacheTtl: 60000 });
}

export function saveChannelVideoToCourse(payload) {
  return request('/channels/save-to-course', { method: 'POST', body: payload });
}
