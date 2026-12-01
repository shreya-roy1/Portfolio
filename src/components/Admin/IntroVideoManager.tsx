import React, { useState, useEffect } from 'react';
import {
  Video,
  Plus,
  Edit3,
  Trash2,
  Eye,
  Copy,
  Check,
  FileText,
  Upload,
  RefreshCw,
  X,
} from 'lucide-react';
import axios from 'axios';

interface IntroVideoRecord {
  id: string;
  slug: string;
  title: string;
  company_name: string;
  s3_key: string;
  mime_type?: string;
  file_size?: string | number;
  is_active: boolean;
  paired_resume_id?: string | null;
  resume_title?: string | null;
  resume_company?: string | null;
  resume_role?: string | null;
}

interface ResumeOption {
  id: string;
  title: string;
  target_company?: string | null;
  target_role?: string | null;
  is_published?: boolean;
}

function formatBytes(bytes?: string | number): string {
  if (!bytes || bytes === 0 || bytes === '0') return '0 B';
  const num = typeof bytes === 'string' ? parseInt(bytes, 10) : bytes;
  if (isNaN(num) || num <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(num) / Math.log(k));
  return parseFloat((num / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

function normalizeSlug(str: string): string {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export const IntroVideoManager: React.FC = () => {
  const [intros, setIntros] = useState<IntroVideoRecord[]>([]);
  const [resumes, setResumes] = useState<ResumeOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  // Modal state
  const [showModal, setShowModal] = useState(false);
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create');
  const [currentId, setCurrentId] = useState<string | null>(null);

  // Form state
  const [companyName, setCompanyName] = useState('');
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState('');
  const [s3Key, setS3Key] = useState('');
  const [fileSize, setFileSize] = useState<number | string>(0);
  const [mimeType, setMimeType] = useState('video/mp4');
  const [pairedResumeId, setPairedResumeId] = useState('');
  const [isActive, setIsActive] = useState(true);

  // Upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  const [copiedSlug, setCopiedSlug] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    try {
      setLoading(true);
      setError('');
      const [introsRes, resumesRes] = await Promise.all([
        axios.get('/api/admin/intros').catch(() => ({ data: [] })),
        axios.get('/api/resumes').catch(() => ({ data: { resumes: [] } })),
      ]);
      setIntros(Array.isArray(introsRes.data) ? introsRes.data : []);
      const rList = Array.isArray(resumesRes.data?.resumes)
        ? resumesRes.data.resumes
        : Array.isArray(resumesRes.data)
        ? resumesRes.data
        : [];
      setResumes(rList);
    } catch (err: any) {
      setError(err.response?.data?.error || err.message || 'Failed to load intro videos.');
    } finally {
      setLoading(false);
    }
  };

  const openCreateModal = () => {
    setModalMode('create');
    setCurrentId(null);
    setCompanyName('');
    setTitle('');
    setSlug('');
    setS3Key('');
    setFileSize(0);
    setMimeType('video/mp4');
    setPairedResumeId('');
    setIsActive(true);
    setSelectedFile(null);
    setUploadProgress(0);
    setShowModal(true);
  };

  const openEditModal = (intro: IntroVideoRecord) => {
    setModalMode('edit');
    setCurrentId(intro.id);
    setCompanyName(intro.company_name || '');
    setTitle(intro.title || '');
    setSlug(intro.slug || '');
    setS3Key(intro.s3_key || '');
    setFileSize(intro.file_size || 0);
    setMimeType(intro.mime_type || 'video/mp4');
    setPairedResumeId(intro.paired_resume_id || '');
    setIsActive(intro.is_active !== undefined ? intro.is_active : true);
    setSelectedFile(null);
    setUploadProgress(0);
    setShowModal(true);
  };

  const handleCompanyNameChange = (val: string) => {
    setCompanyName(val);
    if (modalMode === 'create') {
      const generatedSlug = normalizeSlug(val);
      setSlug(generatedSlug);
      setTitle(val.trim() ? `Video Introduction - ${val.trim()}` : '');
    }
  };

  const handleFileUpload = async () => {
    if (!selectedFile) return;
    try {
      setUploading(true);
      setUploadProgress(0);

      const urlRes = await axios.post('/api/admin/intros/upload-url', {
        fileName: selectedFile.name,
        contentType: selectedFile.type || 'video/mp4',
        slug: slug || 'intro',
      });

      const { uploadUrl, s3Key: generatedKey } = urlRes.data;

      await axios.put(uploadUrl, selectedFile, {
        headers: { 'Content-Type': selectedFile.type || 'video/mp4' },
        onUploadProgress: (progressEvent) => {
          if (progressEvent.total) {
            const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
            setUploadProgress(percent);
          }
        },
      });

      setS3Key(generatedKey);
      setFileSize(selectedFile.size);
      setMimeType(selectedFile.type || 'video/mp4');
      setSuccessMsg('Video uploaded successfully to S3!');
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err: any) {
      alert('Failed to upload video to S3: ' + (err.response?.data?.error || err.message));
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyName.trim()) {
      alert('Company Name is required.');
      return;
    }
    const cleanSlug = normalizeSlug(slug);
    if (!cleanSlug) {
      alert('A valid URL Slug is required.');
      return;
    }
    if (!s3Key.trim()) {
      alert('S3 Key is required. Please upload a video or specify an existing S3 key.');
      return;
    }

    try {
      setSaving(true);
      const payload = {
        company_name: companyName.trim(),
        title: title.trim() || `Video Introduction - ${companyName.trim()}`,
        slug: cleanSlug,
        s3_key: s3Key.trim(),
        mime_type: mimeType,
        file_size: fileSize,
        paired_resume_id: pairedResumeId || null,
        is_active: isActive,
      };

      if (modalMode === 'create') {
        const res = await axios.post('/api/admin/intros', payload);
        setIntros((prev) => [res.data, ...prev]);
        setSuccessMsg(`Created intro video for ${payload.company_name}!`);
      } else {
        const res = await axios.put(`/api/admin/intros/${currentId}`, payload);
        setIntros((prev) => prev.map((item) => (item.id === currentId ? { ...item, ...res.data } : item)));
        setSuccessMsg(`Updated intro video for ${payload.company_name}!`);
      }

      setShowModal(false);
      setTimeout(() => setSuccessMsg(''), 4000);
      fetchData();
    } catch (err: any) {
      alert('Failed to save intro video: ' + (err.response?.data?.error || err.message));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (intro: IntroVideoRecord) => {
    if (!window.confirm(`Are you sure you want to delete the intro video for "${intro.company_name}"?`)) {
      return;
    }
    try {
      await axios.delete(`/api/admin/intros/${intro.id}`);
      setIntros((prev) => prev.filter((i) => i.id !== intro.id));
      setSuccessMsg(`Deleted intro video for ${intro.company_name}.`);
      setTimeout(() => setSuccessMsg(''), 4000);
    } catch (err: any) {
      alert('Failed to delete intro: ' + (err.response?.data?.error || err.message));
    }
  };

  const handleToggleActive = async (intro: IntroVideoRecord) => {
    try {
      const nextActive = !intro.is_active;
      await axios.put(`/api/admin/intros/${intro.id}`, { is_active: nextActive });
      setIntros((prev) => prev.map((i) => (i.id === intro.id ? { ...i, is_active: nextActive } : i)));
    } catch (err: any) {
      alert('Failed to toggle status: ' + (err.response?.data?.error || err.message));
    }
  };

  const copyUrl = (introSlug: string) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    navigator.clipboard.writeText(`${origin}/intro/${introSlug}`);
    setCopiedSlug(introSlug);
    setTimeout(() => setCopiedSlug(null), 2500);
  };

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="relative p-6 rounded-2xl bg-gradient-to-r from-indigo-900/40 via-[#0e0e1a] to-purple-900/30 border border-indigo-500/30 shadow-xl flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-indigo-400">
            <Video size={18} />
            <span className="text-xs font-semibold uppercase tracking-wider">
              Company Video Introduction Manager
            </span>
          </div>
          <h2 className="font-bold text-xl text-white">Private Video Intros</h2>
          <p className="text-xs text-slate-400 max-w-xl">
            Manage private, stream-only candidate video intros for specific companies with exact URL routing and paired resumes.
          </p>
        </div>

        <button
          onClick={openCreateModal}
          className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition-colors flex items-center gap-2 shadow-[0_0_15px_rgba(99,102,241,0.35)] shrink-0"
        >
          <Plus size={15} />
          New Video Intro
        </button>
      </div>

      {successMsg && (
        <div className="p-3.5 rounded-xl bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs flex items-center justify-between">
          <span>{successMsg}</span>
          <button onClick={() => setSuccessMsg('')}><X size={14} /></button>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs flex items-center justify-between">
          <span>{error}</span>
          <button onClick={() => setError('')}><X size={14} /></button>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center p-16 text-slate-400">
          <RefreshCw size={20} className="animate-spin text-indigo-400 mr-2" />
          <span>Loading video intros...</span>
        </div>
      ) : intros.length === 0 ? (
        <div className="p-12 text-center rounded-2xl bg-[#0a0a0f] border border-white/10 space-y-3">
          <Video size={40} className="mx-auto text-slate-600" />
          <h3 className="text-sm font-semibold text-white">No Video Introductions Configured</h3>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Add your first private video introduction for prospective employers with stream-only delivery and resume pairing.
          </p>
          <button
            onClick={openCreateModal}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
          >
            <Plus size={14} /> Add Intro Video
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {intros.map((intro) => {
            const hasPairedResume = Boolean(intro.paired_resume_id);
            const pairedResume = resumes.find((r) => r.id === intro.paired_resume_id);
            const resumeTitle = pairedResume?.title || intro.resume_title || intro.paired_resume_id;

            return (
              <div
                key={intro.id}
                className={`flex flex-col justify-between rounded-2xl bg-[#0a0a0f] border overflow-hidden transition-all ${
                  intro.is_active
                    ? 'border-indigo-500/40 shadow-[0_8px_25px_rgba(0,0,0,0.45)]'
                    : 'border-white/10 opacity-75'
                }`}
              >
                <div className="px-5 py-3.5 bg-black/40 border-b border-white/5 flex items-center justify-between gap-2">
                  <span className="px-2.5 py-0.5 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-200 text-[11px] font-mono font-semibold">
                    {intro.company_name}
                  </span>
                  <button
                    onClick={() => handleToggleActive(intro)}
                    className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border transition-colors ${
                      intro.is_active
                        ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-400'
                        : 'bg-slate-500/15 border-slate-500/30 text-slate-400'
                    }`}
                    title="Click to toggle status"
                  >
                    {intro.is_active ? 'Active' : 'Inactive'}
                  </button>
                </div>

                <div className="p-5 flex-1 flex flex-col space-y-3">
                  <h4 className="font-semibold text-sm text-white">
                    {intro.title || `Video Introduction - ${intro.company_name}`}
                  </h4>

                  <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-black/50 border border-white/10 font-mono text-xs text-sky-400">
                    <span className="truncate">/intro/{intro.slug}</span>
                    <button
                      onClick={() => copyUrl(intro.slug)}
                      className="text-slate-400 hover:text-white shrink-0"
                      title="Copy full URL"
                    >
                      {copiedSlug === intro.slug ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                    </button>
                  </div>

                  <div className="text-xs">
                    <span className="text-slate-500 block mb-1">Paired Resume:</span>
                    {hasPairedResume ? (
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-[11px] font-semibold max-w-full">
                        <FileText size={12} className="shrink-0" />
                        <span className="truncate">{resumeTitle}</span>
                      </div>
                    ) : (
                      <span className="text-slate-500 italic">None (Default Published)</span>
                    )}
                  </div>

                  <div className="mt-auto pt-2 text-[11px] text-slate-500 space-y-0.5">
                    <div>Size: {formatBytes(intro.file_size)}</div>
                    <div className="truncate">Key: {intro.s3_key}</div>
                  </div>
                </div>

                <div className="px-5 py-3 bg-black/40 border-t border-white/5 flex items-center justify-between">
                  <a
                    href={`/intro/${intro.slug}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-indigo-400 hover:text-indigo-300 font-semibold flex items-center gap-1.5"
                  >
                    <Eye size={14} /> View Page
                  </a>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => openEditModal(intro)}
                      className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-indigo-500/20 border border-white/10 text-indigo-300 text-xs flex items-center gap-1"
                    >
                      <Edit3 size={12} /> Edit
                    </button>
                    <button
                      onClick={() => handleDelete(intro)}
                      className="p-1.5 rounded-lg bg-white/5 hover:bg-rose-500/20 border border-white/10 text-rose-400"
                      title="Delete Intro"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="w-full max-w-2xl rounded-2xl bg-[#0e0e16] border border-white/15 shadow-2xl overflow-hidden">
            <div className="px-6 py-4 border-b border-white/10 flex items-center justify-between">
              <h3 className="text-base font-bold text-indigo-300">
                {modalMode === 'create' ? 'Add New Video Introduction' : `Edit Intro — ${companyName}`}
              </h3>
              <button
                onClick={() => !saving && !uploading && setShowModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSubmit}>
              <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto text-xs">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-semibold text-slate-300 mb-1.5">Target Company Name *</label>
                    <input
                      type="text"
                      value={companyName}
                      onChange={(e) => handleCompanyNameChange(e.target.value)}
                      placeholder="e.g. WorkReady Labs"
                      required
                      className="w-full px-3 py-2 rounded-lg bg-white/5 border border-white/15 text-white focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="block font-semibold text-slate-300 mb-1.5">Exact URL Slug *</label>
                    <input
                      type="text"
                      value={slug}
                      onChange={(e) => setSlug(normalizeSlug(e.target.value))}
                      placeholder="e.g. workready-labs"
                      required
                      className="w-full px-3 py-2 rounded-lg bg-white/5 border border-white/15 text-sky-400 font-mono focus:outline-none focus:border-indigo-500"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      Public Link: /intro/{slug || '...'}
                    </p>
                  </div>
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1.5">Video Title Heading</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Video Introduction - WorkReady Labs"
                    className="w-full px-3 py-2 rounded-lg bg-white/5 border border-white/15 text-white focus:outline-none focus:border-indigo-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-300 mb-1.5">Pair Tailored Resume</label>
                  <select
                    value={pairedResumeId}
                    onChange={(e) => setPairedResumeId(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg bg-[#161622] border border-white/15 text-white focus:outline-none focus:border-indigo-500"
                  >
                    <option value="">-- None (Viewer links to default published resume) --</option>
                    {resumes.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.title} {r.target_company ? `(${r.target_company})` : ''} {r.is_published ? '★ Published' : ''}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-500 mt-1">
                    When paired, clicking &quot;View Resume&quot; under the video will directly open this tailored resume.
                  </p>
                </div>

                <div className="p-4 rounded-xl bg-black/40 border border-white/10 space-y-3">
                  <div className="flex items-center gap-2 text-indigo-300 font-semibold">
                    <Upload size={14} /> Video File & S3 Storage
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1.5">Upload Video File directly to Neon S3 (MP4)</label>
                    <div className="flex gap-2">
                      <input
                        type="file"
                        accept="video/mp4,video/*"
                        onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                        disabled={uploading}
                        className="flex-1 text-slate-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:bg-indigo-600 file:text-white file:text-xs file:font-semibold hover:file:bg-indigo-500"
                      />
                      <button
                        type="button"
                        onClick={handleFileUpload}
                        disabled={!selectedFile || uploading}
                        className="px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-white font-semibold shrink-0"
                      >
                        {uploading ? `${uploadProgress}%` : 'Upload to S3'}
                      </button>
                    </div>
                    {uploading && (
                      <div className="w-full h-1.5 bg-white/10 rounded-full mt-2 overflow-hidden">
                        <div
                          style={{ width: `${uploadProgress}%` }}
                          className="h-full bg-sky-400 transition-all duration-150"
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <label className="block text-slate-400 mb-1.5">S3 Storage Key *</label>
                    <input
                      type="text"
                      value={s3Key}
                      onChange={(e) => setS3Key(e.target.value)}
                      placeholder="e.g. intros/workready-labs.mp4"
                      required
                      className="w-full px-3 py-2 rounded-lg bg-white/5 border border-white/15 text-white font-mono focus:outline-none focus:border-indigo-500"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2.5 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={isActive}
                    onChange={(e) => setIsActive(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600 rounded"
                  />
                  <span className="font-semibold text-white">Active (Live & Streamable)</span>
                </label>
              </div>

              <div className="px-6 py-4 border-t border-white/10 flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  disabled={saving || uploading}
                  className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || uploading}
                  className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-semibold"
                >
                  {saving ? 'Saving...' : modalMode === 'create' ? 'Create Intro' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
