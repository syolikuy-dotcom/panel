'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatDistanceToNow } from 'date-fns';
import { id as idLocale } from 'date-fns/locale';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowDownUp,
  ArrowLeft,
  Copy,
  CopyPlus,
  Download,
  Eye,
  FileArchive,
  FileCode2,
  FilePlus2,
  Folder,
  FolderPlus,
  FolderUp,
  Image as ImageIcon,
  Lock,
  MoreHorizontal,
  Move,
  Pencil,
  Save,
  Search,
  Trash2,
  Upload,
  WrapText,
  X,
} from 'lucide-react';
import { apiFetch, buildAuthHeaders } from '@/lib/api';
import { bytesToBase64, encodeTransportParam, wrapTransportBody } from '@/lib/transport';
import { usePanel } from './panel-shell';
import { FileEditorSkeleton, FileManagerSkeleton } from './skeletons';
import { isEditableTextFile, isPreviewableImageFile } from '@/lib/file-types';
import { resolveCodeLanguage } from '@/lib/code-language';
import { FILE_TEMPLATES } from '@/lib/templates';
import CodeEditor, { type CodeEditorHandle } from './code-editor';
import {
  showConfirmDialog,
  showErrorAlert,
  showErrorToast,
  showSuccessToast,
  showWarningAlert,
} from '@/lib/alerts';
import type { FileEntry } from '@/lib/types';

interface ServerFilesTabProps {
  serverId: string;
  canWrite?: boolean;
}

type FileSortKey = 'name' | 'size' | 'updatedAt';
type SortDirection = 'asc' | 'desc';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatUpdatedRelative(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '—';
  try {
    return formatDistanceToNow(new Date(ts), { addSuffix: true, locale: idLocale });
  } catch {
    return '—';
  }
}

function isSystemIgnoredDir(entry: FileEntry): boolean {
  return (
    entry.type === 'directory' &&
    (entry.name === 'node_modules' ||
      entry.name === '.git' ||
      entry.name === '__pycache__' ||
      entry.name === '.venv' ||
      entry.name === '.py_packages')
  );
}

export default function ServerFilesTab({
  serverId,
  canWrite = true,
}: ServerFilesTabProps) {
  const { filesVersionByServer } = usePanel();
  const filesVersion = filesVersionByServer[serverId] || 0;

  const [currentDir, setCurrentDir] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [searchFilter, setSearchFilter] = useState('');
  const [searchScope, setSearchScope] = useState<'current' | 'recursive'>('current');
  const [recursiveResults, setRecursiveResults] = useState<FileEntry[]>([]);
  const [searchingRecursive, setSearchingRecursive] = useState(false);
  const [sortKey, setSortKey] = useState<FileSortKey>('name');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');

  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [loadingFile, setLoadingFile] = useState(false);
  const [fileContent, setFileContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [saving, setSaving] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [editorStats, setEditorStats] = useState({ lines: 1, chars: 0 });

  const [previewImage, setPreviewImage] = useState<{
    path: string;
    url: string;
  } | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const previewUrlRef = useRef<string | null>(null);

  const [newEntryName, setNewEntryName] = useState('');
  const [newEntryType, setNewEntryType] = useState<'file' | 'directory' | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState('empty');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    current: number;
    total: number;
    fileName: string;
    percent: number;
  } | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const dragDepthRef = useRef(0);

  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);

  const [activeMenuPath, setActiveMenuPath] = useState<string | null>(null);
  const [menuPosition, setMenuPosition] = useState<{
    top?: number;
    bottom?: number;
    right: number;
  } | null>(null);

  const [moveModalPaths, setMoveModalPaths] = useState<string[] | null>(null);
  const [newDestPath, setNewDestPath] = useState('');

  const [renameModalPath, setRenameModalPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const folderUploadInputRef = useRef<HTMLInputElement>(null);
  const editorActionRef = useRef<CodeEditorHandle | null>(null);
  const currentDirRef = useRef(currentDir);

  useEffect(() => {
    currentDirRef.current = currentDir;
  }, [currentDir]);

  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
        previewUrlRef.current = null;
      }
    };
  }, []);

  const loadDirectory = useCallback(
    async (dirPath: string, options: { silent?: boolean } = {}) => {
      if (!options.silent) {
        setLoadingList(true);
      }
      try {
        const queryUrl = dirPath
          ? `/api/servers/${serverId}/files?mode=list&ep=${encodeURIComponent(
              encodeTransportParam(dirPath)
            )}`
          : `/api/servers/${serverId}/files?mode=list`;
        const res = await apiFetch<{ path: string; entries: FileEntry[] }>(queryUrl);
        setEntries(res.entries);
        setCurrentDir(dirPath);
        const existingSet = new Set(res.entries.map((item) => item.path));
        setSelectedPaths((prev) => prev.filter((p) => existingSet.has(p)));
      } catch (err) {
        if (!options.silent) {
          await showErrorAlert(
            'Gagal Memuat Direktori',
            err instanceof Error ? err.message : 'Gagal memuat daftar file.'
          );
        }
      } finally {
        if (!options.silent) {
          setLoadingList(false);
        }
      }
    },
    [serverId]
  );

  useEffect(() => {
    let active = true;
    async function init() {
      setLoadingList(true);
      try {
        const res = await apiFetch<{ path: string; entries: FileEntry[] }>(
          `/api/servers/${serverId}/files?mode=list`
        );
        if (active) {
          setEntries(res.entries);
          setCurrentDir('');
          setSelectedPaths([]);
        }
      } catch (err) {
        if (active) {
          await showErrorAlert(
            'Gagal Memuat File',
            err instanceof Error ? err.message : 'Gagal memuat daftar file.'
          );
        }
      } finally {
        if (active) setLoadingList(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, [serverId]);

  useEffect(() => {
    if (filesVersion === 0) return;
    void loadDirectory(currentDirRef.current, { silent: true });
  }, [filesVersion, loadDirectory]);

  useEffect(() => {
    const q = searchFilter.trim();
    if (searchScope !== 'recursive' || !q) {
      return;
    }

    let active = true;
    const timer = setTimeout(async () => {
      if (active) setSearchingRecursive(true);
      try {
        const res = await apiFetch<{ entries: FileEntry[] }>(
          `/api/servers/${serverId}/files?mode=search&ep=${encodeURIComponent(
            encodeTransportParam(q)
          )}`
        );
        if (active) {
          setRecursiveResults(res.entries || []);
        }
      } catch {
        if (active) setRecursiveResults([]);
      } finally {
        if (active) setSearchingRecursive(false);
      }
    }, 240);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [searchFilter, searchScope, serverId, filesVersion]);

  function closeImagePreview() {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewImage(null);
  }

  useEffect(() => {
    if (!activeMenuPath && !newEntryType && !moveModalPaths && !renameModalPath && !previewImage) return;
    const closeMenu = () => {
      setActiveMenuPath(null);
      setMenuPosition(null);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeMenu();
        setNewEntryType(null);
        setMoveModalPaths(null);
        setRenameModalPath(null);
        closeImagePreview();
      }
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('resize', closeMenu);
    window.addEventListener('scroll', closeMenu, { passive: true });
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('resize', closeMenu);
      window.removeEventListener('scroll', closeMenu);
      window.removeEventListener('keydown', handleKey);
    };
  }, [activeMenuPath, newEntryType, moveModalPaths, renameModalPath, previewImage]);

  const visibleEntries = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    const isRecursiveQuery = searchScope === 'recursive' && q.length > 0;
    const baseEntries = isRecursiveQuery ? recursiveResults : entries;
    const filtered =
      !isRecursiveQuery && q
        ? baseEntries.filter((item) => item.name.toLowerCase().includes(q))
        : baseEntries;

    return [...filtered].sort((a, b) => {
      if (a.type !== b.type) {
        return a.type === 'directory' ? -1 : 1;
      }
      let cmp = 0;
      if (sortKey === 'size') {
        cmp = a.size - b.size;
      } else if (sortKey === 'updatedAt') {
        cmp = Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
      } else {
        cmp = (isRecursiveQuery ? a.path : a.name).localeCompare(
          isRecursiveQuery ? b.path : b.name
        );
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
  }, [entries, recursiveResults, searchFilter, searchScope, sortKey, sortDir]);

  const selectableEntries = useMemo(
    () => visibleEntries.filter((entry) => !isSystemIgnoredDir(entry)),
    [visibleEntries]
  );

  const allSelectableChecked =
    selectableEntries.length > 0 &&
    selectableEntries.every((entry) => selectedPaths.includes(entry.path));

  function toggleSelectPath(entryPath: string) {
    setSelectedPaths((prev) =>
      prev.includes(entryPath) ? prev.filter((p) => p !== entryPath) : [...prev, entryPath]
    );
  }

  function toggleSelectAll() {
    if (allSelectableChecked) {
      setSelectedPaths([]);
    } else {
      setSelectedPaths(selectableEntries.map((entry) => entry.path));
    }
  }

  function toggleSort(nextKey: FileSortKey) {
    if (sortKey === nextKey) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(nextKey);
      setSortDir(nextKey === 'name' ? 'asc' : 'desc');
    }
  }

  async function openImagePreview(filePath: string) {
    setActiveMenuPath(null);
    setLoadingPreview(true);
    try {
      const res = await fetch(
        `/api/servers/${serverId}/files?mode=preview&ep=${encodeURIComponent(
          encodeTransportParam(filePath)
        )}`,
        {
          headers: buildAuthHeaders(),
          credentials: 'include',
        }
      );
      if (!res.ok) {
        let msg = `Gagal memuat preview (${res.status})`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data.error) msg = data.error;
        } catch {
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const objectUrl = URL.createObjectURL(blob);
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      previewUrlRef.current = objectUrl;
      setPreviewImage({ path: filePath, url: objectUrl });
    } catch (err) {
      void showErrorToast(
        'Gagal Memuat Gambar',
        err instanceof Error ? err.message : 'Tidak dapat menampilkan preview gambar.'
      );
    } finally {
      setLoadingPreview(false);
    }
  }

  async function openFile(filePath: string) {
    if (isPreviewableImageFile(filePath)) {
      await openImagePreview(filePath);
      return;
    }
    if (!isEditableTextFile(filePath)) {
      await showWarningAlert(
        'Format Tidak Didukung',
        `File "${filePath}" adalah format arsip, paket, atau biner dan tidak dapat diedit sebagai teks. Anda masih dapat mengunduhnya melalui menu aksi.`
      );
      return;
    }
    setSelectedFile(filePath);
    setLoadingFile(true);
    try {
      const res = await apiFetch<{ content: string }>(
        `/api/servers/${serverId}/files?mode=read&ep=${encodeURIComponent(
          encodeTransportParam(filePath)
        )}`
      );
      setFileContent(res.content);
      setSavedContent(res.content);
    } catch (err) {
      setSelectedFile(null);
      await showErrorAlert(
        'Gagal Membuka File',
        err instanceof Error ? err.message : 'Gagal membuka file.'
      );
    } finally {
      setLoadingFile(false);
    }
  }

  async function uploadBytesChunked(
    targetPath: string,
    bytes: Uint8Array,
    isTextSave = false,
    onChunkProgress?: (fraction: number) => void
  ) {
    const CHUNK_SIZE = 96 * 1024;
    if (bytes.length <= CHUNK_SIZE) {
      await apiFetch(`/api/servers/${serverId}/files`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'write',
          path: targetPath,
          content: bytesToBase64(bytes),
          encoding: 'base64',
        }),
      });
      onChunkProgress?.(1);
      return;
    }

    const rand = new Uint8Array(12);
    globalThis.crypto.getRandomValues(rand);
    const uploadId = Array.from(rand, (b) => b.toString(16).padStart(2, '0')).join('');
    const totalChunks = Math.ceil(bytes.length / CHUNK_SIZE);

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
      const start = chunkIndex * CHUNK_SIZE;
      const end = Math.min(bytes.length, start + CHUNK_SIZE);
      const chunkBytes = bytes.subarray(start, end);
      await apiFetch(`/api/servers/${serverId}/files`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'upload_chunk',
          uploadId,
          path: targetPath,
          chunkIndex,
          totalChunks,
          content: bytesToBase64(chunkBytes),
          isTextSave,
        }),
      });
      onChunkProgress?.((chunkIndex + 1) / totalChunks);
    }
  }

  async function saveCurrentFile() {
    if (!selectedFile || !canWrite) return;
    setSaving(true);
    try {
      const rawBytes = new TextEncoder().encode(fileContent);
      if (rawBytes.length <= 96 * 1024) {
        await apiFetch(`/api/servers/${serverId}/files`, {
          method: 'POST',
          body: wrapTransportBody({
            action: 'write',
            path: selectedFile,
            content: fileContent,
            encoding: 'utf8',
          }),
        });
      } else {
        await uploadBytesChunked(selectedFile, rawBytes, true);
      }
      setSavedContent(fileContent);
      void showSuccessToast('File disimpan', selectedFile);
      void loadDirectory(currentDir, { silent: true });
    } catch (err) {
      await showErrorAlert(
        'Gagal Menyimpan File',
        err instanceof Error ? err.message : 'Gagal menyimpan file.'
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleCopyEditorContent() {
    if (!selectedFile) return;
    try {
      await navigator.clipboard.writeText(fileContent);
      void showSuccessToast('Isi file disalin', selectedFile);
    } catch {
      void showErrorToast('Gagal menyalin', 'Browser menolak akses clipboard.');
    }
  }

  async function handleDownloadFile(entryPath: string, filename?: string) {
    setActiveMenuPath(null);
    try {
      const res = await fetch(
        `/api/servers/${serverId}/files?mode=download&ep=${encodeURIComponent(
          encodeTransportParam(entryPath)
        )}`,
        {
          headers: buildAuthHeaders(),
          credentials: 'include',
        }
      );
      if (!res.ok) {
        let msg = `Gagal mengunduh (${res.status})`;
        try {
          const data = (await res.json()) as { error?: string };
          if (data.error) msg = data.error;
        } catch {
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename || entryPath.split('/').pop() || 'download';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      void showSuccessToast('File diunduh', entryPath);
    } catch (err) {
      void showErrorToast(
        'Gagal Mengunduh File',
        err instanceof Error ? err.message : 'Terjadi kesalahan saat mengunduh.'
      );
    }
  }

  async function handleDuplicateEntry(entryPath: string) {
    setActiveMenuPath(null);
    try {
      const res = await apiFetch<{ ok: boolean; duplicatedPath: string }>(
        `/api/servers/${serverId}/files`,
        {
          method: 'POST',
          body: wrapTransportBody({
            action: 'duplicate',
            path: entryPath,
          }),
        }
      );
      void showSuccessToast('Berhasil diduplikasi', res.duplicatedPath);
      await loadDirectory(currentDir);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menduplikasi Item',
        err instanceof Error ? err.message : 'Gagal menduplikasi file atau folder.'
      );
    }
  }

  async function handleCreateEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!newEntryName.trim() || !newEntryType) return;
    const fullPath = currentDir
      ? `${currentDir}/${newEntryName.trim()}`
      : newEntryName.trim();

    try {
      await apiFetch(`/api/servers/${serverId}/files`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'create',
          path: fullPath,
          entryType: newEntryType,
        }),
      });

      const createdType = newEntryType;
      const chosenTemplate =
        createdType === 'file'
          ? FILE_TEMPLATES.find((t) => t.id === selectedTemplateId)
          : null;

      if (createdType === 'file' && chosenTemplate && chosenTemplate.content) {
        await apiFetch(`/api/servers/${serverId}/files`, {
          method: 'POST',
          body: wrapTransportBody({
            action: 'write',
            path: fullPath,
            content: chosenTemplate.content,
            encoding: 'utf8',
          }),
        });
      }

      setNewEntryName('');
      setSelectedTemplateId('empty');
      setNewEntryType(null);
      void showSuccessToast(
        createdType === 'file' ? 'File dibuat' : 'Folder dibuat',
        fullPath
      );
      await loadDirectory(currentDir);
      if (createdType === 'file' && isEditableTextFile(fullPath)) {
        void openFile(fullPath);
      }
    } catch (err) {
      await showErrorAlert(
        'Gagal Membuat Item',
        err instanceof Error ? err.message : 'Gagal membuat item.'
      );
    }
  }

  async function handleDeleteEntry(entryPath: string) {
    setActiveMenuPath(null);
    const confirmed = await showConfirmDialog({
      title: `Hapus "${entryPath}"?`,
      text: 'Item yang dihapus tidak dapat dikembalikan.',
      confirmText: 'Ya, Hapus',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    try {
      await apiFetch(`/api/servers/${serverId}/files`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'delete',
          path: entryPath,
        }),
      });
      if (selectedFile === entryPath) {
        setSelectedFile(null);
        setFileContent('');
        setSavedContent('');
      }
      setSelectedPaths((prev) => prev.filter((p) => p !== entryPath));
      void showSuccessToast('Berhasil dihapus', entryPath);
      await loadDirectory(currentDir);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menghapus',
        err instanceof Error ? err.message : 'Gagal menghapus item.'
      );
    }
  }

  async function handleRenameEntry(e: React.FormEvent) {
    e.preventDefault();
    if (!renameModalPath || !renameValue.trim()) return;
    const trimmed = renameValue.trim().replace(/^\/+|\/+$/g, '');
    if (!trimmed || trimmed.includes('/')) {
      await showErrorAlert('Nama Tidak Valid', 'Masukkan nama file/folder baru tanpa garis miring (/).');
      return;
    }

    const parentParts = renameModalPath.split('/');
    parentParts.pop();
    const newPath = parentParts.length > 0 ? `${parentParts.join('/')}/${trimmed}` : trimmed;

    try {
      await apiFetch(`/api/servers/${serverId}/files`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'rename',
          path: renameModalPath,
          newPath,
        }),
      });
      if (selectedFile === renameModalPath) {
        setSelectedFile(newPath);
      }
      setSelectedPaths((prev) =>
        prev.map((p) => (p === renameModalPath ? newPath : p))
      );
      setRenameModalPath(null);
      setRenameValue('');
      void showSuccessToast('Berhasil diganti nama', newPath);
      await loadDirectory(currentDir);
    } catch (err) {
      await showErrorAlert(
        'Gagal Mengganti Nama',
        err instanceof Error ? err.message : 'Gagal mengganti nama item.'
      );
    }
  }

  async function handleExtractZip(entryPath: string) {
    setActiveMenuPath(null);
    try {
      await apiFetch(`/api/servers/${serverId}/files`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'extract',
          path: entryPath,
        }),
      });
      void showSuccessToast('Arsip ZIP diekstrak', entryPath);
      await loadDirectory(currentDir);
    } catch (err) {
      await showErrorAlert(
        'Gagal Mengekstrak ZIP',
        err instanceof Error ? err.message : 'Gagal mengekstrak ZIP.'
      );
    }
  }

  async function handleArchivePaths(targetPaths: string[]) {
    setActiveMenuPath(null);
    if (targetPaths.length === 0) return;
    setBulkBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; archivePath: string }>(
        `/api/servers/${serverId}/files`,
        {
          method: 'POST',
          body: wrapTransportBody({
            action: 'archive',
            paths: targetPaths,
            currentDir,
          }),
        }
      );
      setSelectedPaths([]);
      void showSuccessToast('Arsip ZIP dibuat', res.archivePath);
      await loadDirectory(currentDir);
    } catch (err) {
      await showErrorAlert(
        'Gagal Mengarsipkan',
        err instanceof Error ? err.message : 'Gagal membuat arsip ZIP.'
      );
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleBulkDelete() {
    if (selectedPaths.length === 0) return;
    const confirmed = await showConfirmDialog({
      title: `Hapus ${selectedPaths.length} item terpilih?`,
      text: 'Seluruh file dan folder yang dipilih akan dihapus permanen.',
      confirmText: 'Ya, Hapus Semua',
      cancelText: 'Batal',
      destructive: true,
    });
    if (!confirmed) return;

    setBulkBusy(true);
    try {
      await apiFetch(`/api/servers/${serverId}/files`, {
        method: 'POST',
        body: wrapTransportBody({
          action: 'deleteMany',
          paths: selectedPaths,
        }),
      });
      if (selectedFile && selectedPaths.includes(selectedFile)) {
        setSelectedFile(null);
        setFileContent('');
        setSavedContent('');
      }
      const deletedCount = selectedPaths.length;
      setSelectedPaths([]);
      void showSuccessToast('Berhasil dihapus', `${deletedCount} item dihapus.`);
      await loadDirectory(currentDir);
    } catch (err) {
      await showErrorAlert(
        'Gagal Menghapus Item',
        err instanceof Error ? err.message : 'Gagal menghapus item terpilih.'
      );
    } finally {
      setBulkBusy(false);
    }
  }

  async function handleMoveEntries(e: React.FormEvent) {
    e.preventDefault();
    if (!moveModalPaths || moveModalPaths.length === 0) return;
    const destination = newDestPath.trim();

    setBulkBusy(true);
    try {
      if (moveModalPaths.length === 1) {
        if (!destination) {
          throw new Error('Path tujuan wajib diisi.');
        }
        await apiFetch(`/api/servers/${serverId}/files`, {
          method: 'POST',
          body: wrapTransportBody({
            action: 'move',
            path: moveModalPaths[0],
            newPath: destination,
          }),
        });
        void showSuccessToast('Berhasil dipindahkan', destination);
      } else {
        await apiFetch(`/api/servers/${serverId}/files`, {
          method: 'POST',
          body: wrapTransportBody({
            action: 'moveMany',
            paths: moveModalPaths,
            targetDir: destination,
          }),
        });
        void showSuccessToast(
          'Berhasil dipindahkan',
          `${moveModalPaths.length} item dipindahkan`
        );
      }
      setMoveModalPaths(null);
      setNewDestPath('');
      setSelectedPaths([]);
      await loadDirectory(currentDir);
    } catch (err) {
      await showErrorAlert(
        'Gagal Memindahkan Item',
        err instanceof Error ? err.message : 'Gagal memindahkan file/folder.'
      );
    } finally {
      setBulkBusy(false);
    }
  }

  async function uploadFileArray(files: File[]) {
    if (files.length === 0) return;
    setUploading(true);
    let uploadedCount = 0;

    try {
      for (let idx = 0; idx < files.length; idx += 1) {
        const file = files[idx];
        const relative =
          'webkitRelativePath' in file && file.webkitRelativePath
            ? file.webkitRelativePath.replace(/^\/+/, '')
            : file.name;
        if (file.size > 25 * 1024 * 1024) {
          throw new Error(`File "${relative}" melebihi batas 25 MB.`);
        }
        setUploadProgress({
          current: idx + 1,
          total: files.length,
          fileName: relative,
          percent: Math.round((idx / files.length) * 100),
        });
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        const targetPath = currentDir ? `${currentDir}/${relative}` : relative;
        await uploadBytesChunked(targetPath, bytes, false, (fileFraction) => {
          setUploadProgress({
            current: idx + 1,
            total: files.length,
            fileName: relative,
            percent: Math.min(100, Math.round(((idx + fileFraction) / files.length) * 100)),
          });
        });
        uploadedCount += 1;
      }
      void showSuccessToast('Upload selesai', `${uploadedCount} file berhasil diunggah.`);
      await loadDirectory(currentDir);
    } catch (err) {
      await showErrorAlert(
        'Gagal Mengunggah File',
        err instanceof Error ? err.message : 'Gagal mengunggah file.'
      );
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  }

  async function handleUploadFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    await uploadFileArray(Array.from(fileList));
    e.target.value = '';
  }

  function handleDragEnter(e: React.DragEvent) {
    if (selectedFile || !canWrite) return;
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current += 1;
    setIsDraggingOver(true);
  }

  function handleDragOver(e: React.DragEvent) {
    if (selectedFile || !canWrite) return;
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
  }

  function handleDragLeave(e: React.DragEvent) {
    if (selectedFile || !canWrite) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingOver(false);
    }
  }

  async function handleDrop(e: React.DragEvent) {
    if (selectedFile || !canWrite) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepthRef.current = 0;
    setIsDraggingOver(false);
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length > 0) {
      await uploadFileArray(files);
    }
  }

  const pathSegments = useMemo(
    () => currentDir.split('/').filter(Boolean),
    [currentDir]
  );

  const hasUnsavedChanges = selectedFile !== null && fileContent !== savedContent;

  return (
    <div
      className="space-y-4 max-w-5xl mx-auto pb-20 relative"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {!selectedFile && (
        <div className="bg-zinc-50 dark:bg-zinc-900/55 border border-zinc-200 dark:border-zinc-800 rounded-lg p-2.5 sm:px-3.5 sm:py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <nav
            aria-label="Breadcrumb direktori"
            className="flex items-center flex-wrap gap-1 text-xs font-mono min-w-0 flex-1"
          >
            <button
              type="button"
              disabled={!currentDir}
              onClick={() => {
                setSelectedPaths([]);
                void loadDirectory('');
              }}
              className={`h-7 px-2 rounded inline-flex items-center font-semibold transition-colors shrink-0 ${
                currentDir
                  ? 'text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer'
                  : 'text-zinc-900 dark:text-zinc-100 cursor-default'
              }`}
              title="Direktori root"
            >
              /
            </button>
            {pathSegments.map((segment, idx) => {
              const targetPath = pathSegments.slice(0, idx + 1).join('/');
              const isLast = idx === pathSegments.length - 1;
              return (
                <React.Fragment key={targetPath}>
                  {idx > 0 && <span className="text-zinc-400 select-none">/</span>}
                  <button
                    type="button"
                    disabled={isLast}
                    onClick={() => {
                      setSelectedPaths([]);
                      void loadDirectory(targetPath);
                    }}
                    className={`h-7 px-1.5 rounded inline-flex items-center truncate max-w-[160px] sm:max-w-[220px] transition-colors ${
                      isLast
                        ? 'text-zinc-900 dark:text-zinc-100 font-semibold cursor-default'
                        : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 cursor-pointer'
                    }`}
                  >
                    {segment}
                  </button>
                </React.Fragment>
              );
            })}
          </nav>

          <input
            ref={uploadInputRef}
            type="file"
            multiple
            onChange={handleUploadFiles}
            className="hidden"
            aria-label="Upload file"
          />
          <input
            ref={folderUploadInputRef}
            type="file"
            multiple
            webkitdirectory=""
            onChange={handleUploadFiles}
            className="hidden"
            aria-label="Upload folder"
          />

          {canWrite ? (
            <div className="grid grid-cols-2 sm:flex sm:items-center gap-1.5 sm:gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setNewEntryType('file');
                  setSelectedTemplateId('empty');
                  setNewEntryName('');
                }}
                className="h-8 px-2 sm:px-3 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950/60 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] sm:text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap min-w-0 transition-colors"
              >
                <FilePlus2 className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">File Baru</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewEntryType('directory');
                  setNewEntryName('');
                }}
                className="h-8 px-2 sm:px-3 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950/60 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] sm:text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap min-w-0 transition-colors"
              >
                <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Folder Baru</span>
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => uploadInputRef.current?.click()}
                className="h-8 px-2 sm:px-3 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950/60 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 text-[11px] sm:text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap min-w-0 transition-colors"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{uploading ? 'Upload...' : 'Upload'}</span>
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => folderUploadInputRef.current?.click()}
                title="Unggah satu folder beserta seluruh subfoldernya"
                className="h-8 px-2 sm:px-3 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950/60 hover:bg-zinc-100 dark:hover:bg-zinc-800 disabled:opacity-50 text-[11px] sm:text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap min-w-0 transition-colors"
              >
                <FolderUp className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Upload Folder</span>
              </button>
            </div>
          ) : (
            <div className="inline-flex items-center gap-1.5 text-[11px] font-mono text-zinc-500 shrink-0">
              <Lock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span>Mode Baca-Saja (files.read)</span>
            </div>
          )}
        </div>
      )}

      {!selectedFile && uploadProgress && (
        <div className="bg-cyan-500/5 border border-cyan-500/30 rounded-lg px-3.5 py-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono text-cyan-700 dark:text-cyan-300 truncate">
              Mengunggah ({uploadProgress.current}/{uploadProgress.total}): {uploadProgress.fileName}
            </span>
            <span className="font-mono tabular-nums text-cyan-600 dark:text-cyan-400 shrink-0">
              {uploadProgress.percent}%
            </span>
          </div>
          <div className="w-full h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
            <div
              className="h-full bg-cyan-500 rounded-full transition-all duration-150"
              style={{ width: `${uploadProgress.percent}%` }}
            />
          </div>
        </div>
      )}

      <AnimatePresence>
        {newEntryType && (
          <motion.form
            initial={{ opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.14 }}
            onSubmit={handleCreateEntry}
            onClick={(e) => e.stopPropagation()}
            className="p-3.5 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 space-y-2.5"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <label
                htmlFor="new-entry-name-input"
                className="text-xs font-medium text-zinc-700 dark:text-zinc-300"
              >
                {newEntryType === 'file' ? 'Buat file baru' : 'Buat folder baru'}
              </label>
              {newEntryType === 'file' && (
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  <span className="text-[11px] text-zinc-500 shrink-0">Template:</span>
                  <select
                    aria-label="Template file"
                    value={selectedTemplateId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSelectedTemplateId(nextId);
                      const tpl = FILE_TEMPLATES.find((t) => t.id === nextId);
                      if (tpl && tpl.id !== 'empty') {
                        setNewEntryName(tpl.defaultName);
                      }
                    }}
                    className="h-7 px-2 rounded bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-[11px] font-mono focus:outline-none focus:border-zinc-500"
                  >
                    {FILE_TEMPLATES.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                id="new-entry-name-input"
                type="text"
                required
                autoFocus
                value={newEntryName}
                onChange={(e) => setNewEntryName(e.target.value)}
                placeholder={newEntryType === 'file' ? 'app.js' : 'src'}
                className="flex-1 min-w-[180px] h-8 px-2.5 rounded bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-mono focus:outline-none focus:border-zinc-500"
              />
              <button
                type="submit"
                className="h-8 px-3 rounded bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium cursor-pointer"
              >
                Buat
              </button>
              <button
                type="button"
                onClick={() => setNewEntryType(null)}
                className="h-8 px-2.5 rounded border border-zinc-300 dark:border-zinc-700 text-xs cursor-pointer"
              >
                Batal
              </button>
            </div>
          </motion.form>
        )}
      </AnimatePresence>

      {renameModalPath && (
        <form
          onSubmit={handleRenameEntry}
          onClick={(e) => e.stopPropagation()}
          className="p-4 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 space-y-3"
        >
          <div className="text-xs font-semibold">
            Ganti Nama &quot;{renameModalPath}&quot;
          </div>
          <input
            type="text"
            required
            autoFocus
            aria-label="Nama baru"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            placeholder="nama-baru.ext"
            className="w-full h-8 px-2.5 rounded bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-mono focus:outline-none focus:border-zinc-500"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              className="h-8 px-3 rounded bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium cursor-pointer"
            >
              Simpan Nama
            </button>
            <button
              type="button"
              onClick={() => setRenameModalPath(null)}
              className="h-8 px-2.5 rounded border border-zinc-300 dark:border-zinc-700 text-xs cursor-pointer"
            >
              Batal
            </button>
          </div>
        </form>
      )}

      {moveModalPaths && moveModalPaths.length > 0 && (
        <form
          onSubmit={handleMoveEntries}
          onClick={(e) => e.stopPropagation()}
          className="p-4 rounded-lg bg-zinc-50 dark:bg-zinc-900 border border-zinc-300 dark:border-zinc-700 space-y-3"
        >
          <div className="text-xs font-semibold">
            {moveModalPaths.length === 1
              ? `Pindahkan "${moveModalPaths[0]}"`
              : `Pindahkan ${moveModalPaths.length} item ke direktori tujuan`}
          </div>
          <input
            type="text"
            required={moveModalPaths.length === 1}
            autoFocus
            aria-label="Path tujuan"
            value={newDestPath}
            onChange={(e) => setNewDestPath(e.target.value)}
            placeholder={
              moveModalPaths.length === 1
                ? 'path/baru/nama-file-atau-folder'
                : 'folder-tujuan (kosongkan untuk root /)'
            }
            className="w-full h-8 px-2.5 rounded bg-white dark:bg-zinc-950 border border-zinc-300 dark:border-zinc-700 text-xs font-mono focus:outline-none focus:border-zinc-500"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={bulkBusy}
              className="h-8 px-3 rounded bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium cursor-pointer disabled:opacity-50"
            >
              Pindahkan
            </button>
            <button
              type="button"
              onClick={() => setMoveModalPaths(null)}
              className="h-8 px-2.5 rounded border border-zinc-300 dark:border-zinc-700 text-xs cursor-pointer"
            >
              Batal
            </button>
          </div>
        </form>
      )}

      {selectedFile ? (
        <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-[#09090B] flex flex-col shadow-xl">
          <div className="px-3 sm:px-4 py-2.5 bg-[#141820] border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2 sm:gap-3 text-xs font-mono text-zinc-300 min-w-0 flex-1">
              <button
                type="button"
                onClick={async () => {
                  if (hasUnsavedChanges) {
                    const discard = await showConfirmDialog({
                      title: 'Perubahan belum disimpan',
                      text: `Tutup "${selectedFile}" tanpa menyimpan perubahan?`,
                      confirmText: 'Ya, Tutup',
                      cancelText: 'Batal',
                      destructive: true,
                    });
                    if (!discard) return;
                  }
                  setSelectedFile(null);
                }}
                className="text-zinc-400 hover:text-zinc-100 inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
                title="Kembali ke Daftar File"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Kembali</span>
              </button>
              <span className="text-zinc-600 shrink-0">/</span>
              <span className="font-semibold text-zinc-200 truncate">
                {selectedFile}
                {hasUnsavedChanges ? ' *' : ''}
              </span>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <span className="hidden md:inline-flex items-center text-[10px] font-mono text-zinc-400 tabular-nums mr-1">
                {resolveCodeLanguage(selectedFile).name} · {editorStats.lines} baris · {editorStats.chars} kar
              </span>

              <button
                type="button"
                onClick={() => editorActionRef.current?.openSearch()}
                title="Cari di dalam file (Ctrl+F)"
                aria-label="Cari di editor"
                className="h-7 px-2 rounded bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Search className="w-3 h-3" />
                <span className="hidden sm:inline">Cari</span>
              </button>

              <button
                type="button"
                onClick={() => setWordWrap((w) => !w)}
                aria-pressed={wordWrap}
                title="Toggle Word Wrap"
                className={`h-7 px-2 rounded text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                  wordWrap
                    ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40'
                    : 'bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300'
                }`}
              >
                <WrapText className="w-3 h-3" />
                <span className="hidden sm:inline">Wrap</span>
              </button>

              <button
                type="button"
                onClick={handleCopyEditorContent}
                title="Salin seluruh isi file"
                className="h-7 px-2 rounded bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Copy className="w-3 h-3" />
              </button>

              <button
                type="button"
                onClick={() => void handleDownloadFile(selectedFile)}
                title="Unduh file ini"
                className="h-7 px-2 rounded bg-zinc-800/80 hover:bg-zinc-700 text-zinc-300 text-[11px] inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
              </button>

              {canWrite ? (
                <button
                  type="button"
                  disabled={saving || loadingFile || !hasUnsavedChanges}
                  onClick={saveCurrentFile}
                  className="h-7 px-3 rounded bg-emerald-600 text-white hover:bg-emerald-700 disabled:bg-zinc-800 disabled:text-zinc-400 disabled:opacity-60 text-xs font-medium inline-flex items-center gap-1 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Save className="w-3 h-3" />
                  <span>{saving ? 'Menyimpan...' : 'Simpan'}</span>
                </button>
              ) : (
                <span className="h-7 px-2.5 rounded bg-zinc-800/80 text-zinc-400 text-[11px] font-mono inline-flex items-center gap-1 shrink-0 whitespace-nowrap">
                  <Lock className="w-3 h-3" />
                  <span>Baca-Saja</span>
                </span>
              )}
            </div>
          </div>

          {loadingFile ? (
            <FileEditorSkeleton />
          ) : (
            <CodeEditor
              filename={selectedFile}
              value={fileContent}
              onChange={setFileContent}
              onStatsChange={setEditorStats}
              editorActionRef={editorActionRef}
              wordWrap={wordWrap}
              readOnly={!canWrite}
              onSave={() => {
                if (canWrite && hasUnsavedChanges && !saving) {
                  void saveCurrentFile();
                }
              }}
            />
          )}
        </div>
      ) : (
        <div className="relative border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden bg-white dark:bg-[#0c0c0e] flex flex-col shadow-sm">
          {isDraggingOver && (
            <div className="absolute inset-0 z-40 bg-cyan-500/10 backdrop-blur-[1px] border-2 border-dashed border-cyan-500 rounded-lg flex flex-col items-center justify-center gap-2 pointer-events-none">
              <Upload className="w-7 h-7 text-cyan-500" />
              <div className="text-xs font-semibold text-cyan-600 dark:text-cyan-300">
                Lepaskan file untuk mengunggah ke /{currentDir}
              </div>
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Maksimum 25 MB per file
              </div>
            </div>
          )}

          {/* Directory Filter & Sort Toolbar */}
          <div className="px-3 sm:px-4 py-2 bg-zinc-50/70 dark:bg-zinc-900/40 border-b border-zinc-200 dark:border-zinc-800 flex flex-col lg:flex-row lg:items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
              <div className="relative flex-1 sm:max-w-xs min-w-[160px]">
                <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  aria-label="Filter file di direktori"
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder={
                    searchScope === 'recursive'
                      ? 'Cari file di semua subfolder...'
                      : 'Cari file di folder ini...'
                  }
                  className="w-full h-7 pl-8 pr-7 rounded bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-xs text-zinc-900 dark:text-zinc-100 focus:outline-none focus:border-zinc-500"
                />
                {searchFilter && (
                  <button
                    type="button"
                    onClick={() => setSearchFilter('')}
                    aria-label="Reset pencarian file"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              <div className="inline-flex items-center rounded border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-0.5 text-[11px] shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setSearchScope('current');
                    setSearchingRecursive(false);
                  }}
                  className={`h-6 px-2 rounded cursor-pointer transition-colors ${
                    searchScope === 'current'
                      ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 font-medium'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Folder ini
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSearchScope('recursive');
                    if (searchFilter.trim()) {
                      setSearchingRecursive(true);
                    }
                  }}
                  className={`h-6 px-2 rounded cursor-pointer transition-colors ${
                    searchScope === 'recursive'
                      ? 'bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 font-medium'
                      : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  Semua subfolder
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 shrink-0 overflow-x-auto">
              <span className="hidden sm:inline text-zinc-400 mr-0.5">Urutkan:</span>
              {(
                [
                  { id: 'name', label: 'Nama' },
                  { id: 'size', label: 'Ukuran' },
                  { id: 'updatedAt', label: 'Diubah' },
                ] as const
              ).map((col) => (
                <button
                  key={col.id}
                  type="button"
                  onClick={() => toggleSort(col.id)}
                  className={`h-6 px-2 rounded inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                    sortKey === col.id
                      ? 'bg-zinc-200/80 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 font-medium'
                      : 'hover:bg-zinc-200/50 dark:hover:bg-zinc-800/60 text-zinc-500'
                  }`}
                >
                  <span>{col.label}</span>
                  {sortKey === col.id && <ArrowDownUp className="w-2.5 h-2.5" />}
                </button>
              ))}
            </div>
          </div>

          {loadingList || (searchScope === 'recursive' && searchFilter.trim().length > 0 && searchingRecursive) ? (
            <FileManagerSkeleton />
          ) : visibleEntries.length === 0 && !(searchScope === 'recursive' && searchFilter.trim()) && entries.length === 0 ? (
            <div className="p-10 text-xs text-zinc-500 text-center space-y-1.5">
              <div>Direktori ini masih kosong.</div>
              <div className="text-[11px] text-zinc-400">
                {canWrite
                  ? 'Seret file ke sini untuk mengunggah, atau klik "File Baru" untuk mulai dari template.'
                  : 'Folder workspace ini belum memiliki file.'}
              </div>
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="p-8 text-xs text-zinc-500 text-center">
              Tidak ada file atau folder yang cocok dengan &quot;{searchFilter}&quot;.
            </div>
          ) : (
            <>
              {canWrite && selectableEntries.length > 0 && (
                <div className="px-3 sm:px-4 py-2 bg-zinc-50/80 dark:bg-zinc-900/50 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between text-[11px] text-zinc-500">
                  <label className="inline-flex items-center gap-3 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allSelectableChecked}
                      onChange={toggleSelectAll}
                      aria-label="Pilih semua item"
                      className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 accent-zinc-900 dark:accent-zinc-100 cursor-pointer"
                    />
                    <span className="font-medium text-zinc-600 dark:text-zinc-400 tabular-nums">
                      {selectedPaths.length > 0
                        ? `${selectedPaths.length} dipilih`
                        : `${visibleEntries.length} item`}
                    </span>
                  </label>
                  <span className="hidden sm:inline text-[10px] text-zinc-400">
                    Drag &amp; drop file ke daftar untuk upload
                  </span>
                </div>
              )}

              <div
                onScroll={() => {
                  if (activeMenuPath) {
                    setActiveMenuPath(null);
                    setMenuPosition(null);
                  }
                }}
                className="divide-y divide-zinc-100 dark:divide-zinc-800/70 overflow-y-auto max-h-[560px]"
              >
                {visibleEntries.map((entry) => {
                  const isZip = entry.name.toLowerCase().endsWith('.zip');
                  const isImage = entry.type === 'file' && isPreviewableImageFile(entry.name);
                  const isDir = entry.type === 'directory';
                  const isIgnored = isSystemIgnoredDir(entry);
                  const canEdit = !isDir && isEditableTextFile(entry.name);
                  const isChecked = canWrite && selectedPaths.includes(entry.path);
                  const showActionMenu = canWrite || !isDir;
                  const isRecursiveResult = searchScope === 'recursive' && searchFilter.trim().length > 0;

                  return (
                    <div
                      key={entry.path}
                      className={`px-3 sm:px-4 py-2.5 flex items-center justify-between gap-2 sm:gap-3 text-xs transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/60 relative ${
                        isChecked ? 'bg-zinc-100/70 dark:bg-zinc-900/80' : ''
                      }`}
                    >
                      <div className="flex items-center gap-3 flex-1 min-w-0">
                        {canWrite && (
                          <input
                            type="checkbox"
                            disabled={isIgnored}
                            checked={isChecked}
                            onChange={() => toggleSelectPath(entry.path)}
                            aria-label={`Pilih ${entry.name}`}
                            className="w-4 h-4 rounded border-zinc-300 dark:border-zinc-700 accent-zinc-900 dark:accent-zinc-100 cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
                          />
                        )}

                        <button
                          type="button"
                          disabled={isIgnored}
                          onClick={() => {
                            if (isDir) {
                              setSelectedPaths([]);
                              setSearchFilter('');
                              setSearchScope('current');
                              void loadDirectory(entry.path);
                            } else {
                              void openFile(entry.path);
                            }
                          }}
                          className="flex-1 flex items-center gap-2.5 text-left min-w-0 py-0.5 cursor-pointer disabled:opacity-50"
                        >
                          {isDir ? (
                            <Folder className="w-4 h-4 text-zinc-500 dark:text-zinc-400 shrink-0" />
                          ) : isZip ? (
                            <FileArchive className="w-4 h-4 text-zinc-600 dark:text-zinc-300 shrink-0" />
                          ) : isImage ? (
                            <ImageIcon className="w-4 h-4 text-cyan-600 dark:text-cyan-400 shrink-0" />
                          ) : (
                            <FileCode2 className="w-4 h-4 text-zinc-400 shrink-0" />
                          )}
                          <span
                            className={`font-mono truncate ${
                              isDir || canEdit || isImage
                                ? 'font-medium text-zinc-900 dark:text-zinc-100'
                                : 'text-zinc-500 dark:text-zinc-400'
                            }`}
                          >
                            {isRecursiveResult ? entry.path : entry.name}
                          </span>
                        </button>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        {entry.type === 'file' && (
                          <span className="text-[11px] font-mono tabular-nums text-zinc-400 dark:text-zinc-500 hidden sm:inline">
                            {formatBytes(entry.size)}
                          </span>
                        )}
                        <span className="text-[11px] text-zinc-400 dark:text-zinc-500 hidden md:inline w-24 text-right truncate">
                          {formatUpdatedRelative(entry.updatedAt)}
                        </span>

                        {showActionMenu && (
                          <div className="relative">
                            <button
                              type="button"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                if (activeMenuPath === entry.path) {
                                  setActiveMenuPath(null);
                                  setMenuPosition(null);
                                  return;
                                }
                                const rect = ev.currentTarget.getBoundingClientRect();
                                const openUpward =
                                  window.innerHeight - rect.bottom < 250 && rect.top > 250;
                                setMenuPosition(
                                  openUpward
                                    ? {
                                        bottom: window.innerHeight - rect.top + 4,
                                        right: Math.max(8, window.innerWidth - rect.right),
                                      }
                                    : {
                                        top: rect.bottom + 4,
                                        right: Math.max(8, window.innerWidth - rect.right),
                                      }
                                );
                                setActiveMenuPath(entry.path);
                              }}
                              aria-label={`Menu aksi ${entry.name}`}
                              aria-haspopup="menu"
                              aria-expanded={activeMenuPath === entry.path}
                              className="w-8 h-8 rounded flex items-center justify-center text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                            >
                              <MoreHorizontal className="w-4 h-4" />
                            </button>

                            {activeMenuPath === entry.path && menuPosition && (
                              <div
                                role="menu"
                                onClick={(ev) => ev.stopPropagation()}
                                style={{
                                  position: 'fixed',
                                  top: menuPosition.top,
                                  bottom: menuPosition.bottom,
                                  right: menuPosition.right,
                                }}
                                className="w-48 rounded-md shadow-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 py-1 z-50 text-xs"
                              >
                                {isImage && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void openImagePreview(entry.path)}
                                    className="w-full px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Eye className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
                                    <span>Lihat Gambar</span>
                                  </button>
                                )}

                                {!isDir && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void handleDownloadFile(entry.path, entry.name)}
                                    className="w-full px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Download className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                                    <span>Unduh File</span>
                                  </button>
                                )}

                                {canWrite && !isIgnored && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void handleDuplicateEntry(entry.path)}
                                    className="w-full px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                                  >
                                    <CopyPlus className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                                    <span>Duplikasi</span>
                                  </button>
                                )}

                                {canWrite && !isIgnored && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setActiveMenuPath(null);
                                      setRenameModalPath(entry.path);
                                      setRenameValue(entry.name);
                                    }}
                                    className="w-full px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                                    <span>Ganti Nama</span>
                                  </button>
                                )}

                                {canWrite && !isIgnored && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      setActiveMenuPath(null);
                                      setMoveModalPaths([entry.path]);
                                      setNewDestPath(entry.path);
                                    }}
                                    className="w-full px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Move className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                                    <span>Pindahkan</span>
                                  </button>
                                )}

                                {canWrite && isZip && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => handleExtractZip(entry.path)}
                                    className="w-full px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                                  >
                                    <FileArchive className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                                    <span>Ekstrak ZIP</span>
                                  </button>
                                )}

                                {canWrite && !isIgnored && !isZip && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => handleArchivePaths([entry.path])}
                                    className="w-full px-3 py-2 text-left text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 flex items-center gap-2 cursor-pointer"
                                  >
                                    <FileArchive className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
                                    <span>Arsipkan (.zip)</span>
                                  </button>
                                )}

                                {canWrite && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => handleDeleteEntry(entry.path)}
                                    className="w-full px-3 py-2 text-left text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 flex items-center gap-2 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5 shrink-0" />
                                    <span>Hapus</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}

      {canWrite && !selectedFile && selectedPaths.length > 0 && (
        <div className="sticky bottom-4 z-30 flex justify-center pointer-events-none">
          <div className="pointer-events-auto inline-flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-white/95 dark:bg-zinc-900/95 backdrop-blur border border-zinc-200 dark:border-zinc-700 shadow-2xl">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => {
                setMoveModalPaths(selectedPaths);
                setNewDestPath(currentDir);
              }}
              className="h-8 px-3 rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:opacity-90 disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-opacity"
            >
              <Move className="w-3.5 h-3.5 shrink-0" />
              <span>Move</span>
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => handleArchivePaths(selectedPaths)}
              className="h-8 px-3 rounded-md border border-zinc-300 dark:border-zinc-700 bg-zinc-100 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 hover:bg-zinc-200 dark:hover:bg-zinc-700 disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <FileArchive className="w-3.5 h-3.5 shrink-0" />
              <span>Archive</span>
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={handleBulkDelete}
              className="h-8 px-3 rounded-md border border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-500/20 disabled:opacity-50 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Delete</span>
            </button>
          </div>
        </div>
      )}

      {(previewImage || loadingPreview) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Preview gambar"
          onClick={(e) => {
            if (e.target === e.currentTarget && !loadingPreview) closeImagePreview();
          }}
        >
          <div className="w-full max-w-3xl bg-white dark:bg-[#111113] border border-zinc-200 dark:border-zinc-800 rounded-xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
            <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <ImageIcon className="w-4 h-4 text-cyan-500 shrink-0" />
                <span className="text-xs font-mono font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                  {previewImage?.path || 'Memuat gambar...'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {previewImage && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadFile(previewImage.path)}
                    className="h-7 px-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 hover:bg-zinc-100 dark:hover:bg-zinc-800 text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    <span>Unduh</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeImagePreview}
                  aria-label="Tutup preview gambar"
                  className="w-7 h-7 rounded flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 flex-1 overflow-auto flex items-center justify-center bg-zinc-950/95 min-h-[240px]">
              {loadingPreview || !previewImage ? (
                <div className="text-xs font-mono text-zinc-400">Memuat gambar...</div>
              ) : (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={previewImage.url}
                  alt={previewImage.path}
                  className="max-w-full max-h-[70vh] object-contain rounded border border-zinc-800"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
