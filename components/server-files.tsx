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
      className="space-y-4 pb-20 relative"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {!selectedFile && (
        <div className="zh-card p-3 sm:px-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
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
              className={`h-8 px-2.5 rounded-[10px] inline-flex items-center font-bold border-[2px] transition-colors shrink-0 ${
                currentDir
                  ? 'border-[var(--ink)] bg-[var(--card2)] text-[var(--text)] hover:bg-[rgb(var(--acc))] hover:text-[var(--me-t)] cursor-pointer'
                  : 'border-[var(--ink)] bg-[rgb(var(--acc))] text-[var(--me-t)] cursor-default'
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
                  <span className="text-[var(--mute)] select-none font-bold">/</span>
                  <button
                    type="button"
                    disabled={isLast}
                    onClick={() => {
                      setSelectedPaths([]);
                      void loadDirectory(targetPath);
                    }}
                    className={`h-8 px-2.5 rounded-[10px] inline-flex items-center truncate max-w-[160px] sm:max-w-[220px] font-bold border-[2px] transition-colors ${
                      isLast
                        ? 'border-[var(--ink)] bg-[rgb(var(--acc))] text-[var(--me-t)] cursor-default'
                        : 'border-transparent text-[var(--dim)] hover:text-[var(--text)] hover:bg-[var(--card2)] cursor-pointer'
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
            <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setNewEntryType('file');
                  setSelectedTemplateId('empty');
                  setNewEntryName('');
                }}
                className="zh-btn xs"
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
                className="zh-btn sec xs"
              >
                <FolderPlus className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Folder Baru</span>
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => uploadInputRef.current?.click()}
                className="zh-btn sec xs"
              >
                <Upload className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{uploading ? 'Upload...' : 'Upload'}</span>
              </button>
              <button
                type="button"
                disabled={uploading}
                onClick={() => folderUploadInputRef.current?.click()}
                title="Unggah satu folder beserta seluruh subfoldernya"
                className="zh-btn yellow xs"
              >
                <FolderUp className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Folder</span>
              </button>
            </div>
          ) : (
            <span className="zh-tag card2 shrink-0">
              <Lock className="w-3 h-3" />
              <span>Baca-Saja (files.read)</span>
            </span>
          )}
        </div>
      )}

      {!selectedFile && uploadProgress && (
        <div className="zh-card-sm p-3.5 space-y-2 bg-[var(--card2)]">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-mono font-bold text-[var(--text)] truncate">
              Mengunggah ({uploadProgress.current}/{uploadProgress.total}): {uploadProgress.fileName}
            </span>
            <span className="zh-tag acc font-mono tabular-nums shrink-0">
              {uploadProgress.percent}%
            </span>
          </div>
          <div className="w-full h-2.5 rounded-full bg-[var(--card)] border-[2px] border-[var(--ink)] overflow-hidden">
            <div
              className="h-full bg-[rgb(var(--acc))] transition-all duration-150"
              style={{ width: `${uploadProgress.percent}%` }}
            />
          </div>
        </div>
      )}

      <AnimatePresence>
        {newEntryType && (
          <motion.form
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.14 }}
            onSubmit={handleCreateEntry}
            onClick={(e) => e.stopPropagation()}
            className="zh-card p-4 space-y-3"
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <label
                htmlFor="new-entry-name-input"
                className="text-[13px] font-bold text-[var(--text)]"
              >
                {newEntryType === 'file' ? 'Buat file baru' : 'Buat folder baru'}
              </label>
              {newEntryType === 'file' && (
                <div className="flex items-center gap-2 overflow-x-auto zh-no-scrollbar">
                  <span className="text-[11px] font-bold text-[var(--dim)] shrink-0">Template:</span>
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
                    className="zh-inp !w-auto !min-h-[34px] !py-1 text-xs font-mono"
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
                className="zh-inp flex-1 min-w-[180px] !min-h-[40px] font-mono text-xs"
              />
              <button type="submit" className="zh-btn sm">
                Buat
              </button>
              <button
                type="button"
                onClick={() => setNewEntryType(null)}
                className="zh-btn sec sm"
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
          className="zh-card p-4 space-y-3"
        >
          <div className="text-[13px] font-bold text-[var(--text)]">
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
            className="zh-inp !min-h-[40px] font-mono text-xs"
          />
          <div className="flex items-center gap-2">
            <button type="submit" className="zh-btn sm">
              Simpan Nama
            </button>
            <button
              type="button"
              onClick={() => setRenameModalPath(null)}
              className="zh-btn sec sm"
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
          className="zh-card p-4 space-y-3"
        >
          <div className="text-[13px] font-bold text-[var(--text)]">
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
            className="zh-inp !min-h-[40px] font-mono text-xs"
          />
          <div className="flex items-center gap-2">
            <button type="submit" disabled={bulkBusy} className="zh-btn sm">
              Pindahkan
            </button>
            <button
              type="button"
              onClick={() => setMoveModalPaths(null)}
              className="zh-btn sec sm"
            >
              Batal
            </button>
          </div>
        </form>
      )}

      {selectedFile ? (
        <div className="bg-[#0b1024] border-[2.5px] border-[var(--ink)] rounded-[22px] shadow-[var(--sh-l)] overflow-hidden flex flex-col">
          <div className="px-3.5 sm:px-4 py-2.5 bg-[#151c3b] border-b-[2.5px] border-[var(--ink)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
            <div className="flex items-center gap-2 sm:gap-3 text-xs font-mono text-slate-200 min-w-0 flex-1">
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
                className="h-7 px-2.5 rounded-[10px] bg-[#242c58] hover:bg-[#2d3769] border-[2px] border-[#070a1a] text-slate-100 font-bold inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
                title="Kembali ke Daftar File"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Kembali</span>
              </button>
              <span className="font-bold text-white truncate min-w-0">
                {selectedFile}
                {hasUnsavedChanges ? ' *' : ''}
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-1.5 sm:gap-2 shrink-0">
              <span className="hidden md:inline-flex items-center text-[10.5px] font-mono text-slate-400 tabular-nums mr-1">
                {resolveCodeLanguage(selectedFile).name} · {editorStats.lines} baris · {editorStats.chars} kar
              </span>

              <button
                type="button"
                onClick={() => editorActionRef.current?.openSearch()}
                title="Cari di dalam file (Ctrl+F)"
                aria-label="Cari di editor"
                className="h-7 px-2.5 rounded-[9px] border-[2px] border-[#070a1a] bg-[#242c58] hover:bg-[#2d3769] text-slate-200 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Search className="w-3 h-3" />
                <span className="hidden sm:inline">Cari</span>
              </button>

              <button
                type="button"
                onClick={() => setWordWrap((w) => !w)}
                aria-pressed={wordWrap}
                title="Toggle Word Wrap"
                className={`h-7 px-2.5 rounded-[9px] border-[2px] border-[#070a1a] text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap ${
                  wordWrap
                    ? 'bg-[rgb(var(--acc))] text-[var(--me-t)]'
                    : 'bg-[#242c58] hover:bg-[#2d3769] text-slate-200'
                }`}
              >
                <WrapText className="w-3 h-3" />
                <span className="hidden sm:inline">Wrap</span>
              </button>

              <button
                type="button"
                onClick={handleCopyEditorContent}
                title="Salin seluruh isi file"
                aria-label="Salin isi file"
                className="h-7 px-2.5 rounded-[9px] border-[2px] border-[#070a1a] bg-[#242c58] hover:bg-[#2d3769] text-slate-200 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Copy className="w-3 h-3" />
              </button>

              <button
                type="button"
                onClick={() => void handleDownloadFile(selectedFile)}
                title="Unduh file ini"
                aria-label="Unduh file"
                className="h-7 px-2.5 rounded-[9px] border-[2px] border-[#070a1a] bg-[#242c58] hover:bg-[#2d3769] text-slate-200 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3 h-3" />
              </button>

              {canWrite ? (
                <button
                  type="button"
                  disabled={saving || loadingFile || !hasUnsavedChanges}
                  onClick={saveCurrentFile}
                  className="h-7 px-3 rounded-[9px] border-[2px] border-[#070a1a] bg-[rgb(var(--acc))] text-[var(--me-t)] disabled:opacity-45 text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0 whitespace-nowrap"
                >
                  <Save className="w-3 h-3" />
                  <span>{saving ? 'Menyimpan...' : 'Simpan'}</span>
                </button>
              ) : (
                <span className="zh-tag card2">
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
        <div className="zh-card relative overflow-hidden flex flex-col">
          {isDraggingOver && (
            <div className="absolute inset-0 z-40 bg-[rgb(var(--acc)/0.16)] backdrop-blur-[2px] border-[3px] border-dashed border-[rgb(var(--acc))] rounded-[16px] flex flex-col items-center justify-center gap-2 pointer-events-none">
              <div className="zh-qi !w-12 !h-12 bg-[rgb(var(--acc))] text-[var(--me-t)]">
                <Upload className="w-6 h-6" />
              </div>
              <div className="text-[14px] font-bold text-[var(--text)]">
                Lepaskan file untuk mengunggah ke /{currentDir}
              </div>
              <div className="text-xs font-mono text-[var(--dim)]">Maksimum 25 MB per file</div>
            </div>
          )}

          {/* Directory Filter & Sort Toolbar */}
          <div className="px-3.5 sm:px-4 py-3 bg-[var(--card2)] border-b-[2.5px] border-[var(--ink)] flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
              <div className="zh-search !h-9 w-full sm:flex-1 sm:max-w-xs min-w-0">
                <Search className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
                <input
                  type="text"
                  aria-label="Filter file di direktori"
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder={
                    searchScope === 'recursive'
                      ? 'Cari di semua subfolder...'
                      : 'Cari file di folder ini...'
                  }
                  className="!text-xs"
                />
                {searchFilter && (
                  <button
                    type="button"
                    onClick={() => setSearchFilter('')}
                    aria-label="Reset pencarian file"
                    className="text-[var(--dim)] hover:text-[var(--text)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="zh-seg !p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    setSearchScope('current');
                    setSearchingRecursive(false);
                  }}
                  className={searchScope === 'current' ? 'on !min-h-[28px] !text-[11px]' : '!min-h-[28px] !text-[11px]'}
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
                  className={searchScope === 'recursive' ? 'on !min-h-[28px] !text-[11px]' : '!min-h-[28px] !text-[11px]'}
                >
                  Semua subfolder
                </button>
              </div>
            </div>

            <div className="flex items-center gap-1.5 text-[11px] max-w-full shrink-0 overflow-x-auto zh-no-scrollbar">
              <span className="hidden sm:inline font-bold text-[var(--dim)] mr-0.5">Urut:</span>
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
                  className={`zh-chip !h-7 !px-2.5 !text-[11px] ${
                    sortKey === col.id ? 'on' : ''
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
            <div className="p-10 text-center space-y-2">
              <div className="text-[14px] font-bold text-[var(--text)]">Direktori ini masih kosong.</div>
              <div className="text-xs text-[var(--dim)]">
                {canWrite
                  ? 'Seret file ke sini untuk mengunggah, atau klik "File Baru" untuk mulai dari template.'
                  : 'Folder workspace ini belum memiliki file.'}
              </div>
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="p-8 text-xs font-bold text-[var(--dim)] text-center">
              Tidak ada file atau folder yang cocok dengan &quot;{searchFilter}&quot;.
            </div>
          ) : (
            <>
              {canWrite && selectableEntries.length > 0 && (
                <div className="px-3.5 sm:px-4 py-2 bg-[var(--card2)]/65 border-b-[2px] border-[rgb(var(--wpc)/0.14)] flex items-center justify-between text-xs">
                  <label className="inline-flex items-center gap-3 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={allSelectableChecked}
                      onChange={toggleSelectAll}
                      aria-label="Pilih semua item"
                      className="w-4 h-4 rounded accent-[rgb(var(--acc))] cursor-pointer"
                    />
                    <span className="font-bold text-[var(--dim)] tabular-nums">
                      {selectedPaths.length > 0
                        ? `${selectedPaths.length} dipilih`
                        : `${visibleEntries.length} item`}
                    </span>
                  </label>
                  <span className="hidden sm:inline text-[11px] font-mono text-[var(--mute)]">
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
                className="divide-y-[2px] divide-[rgb(var(--wpc)/0.1)] overflow-y-auto max-h-[560px]"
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
                      className={`px-3.5 sm:px-4 py-2.5 flex items-center justify-between gap-2 sm:gap-3 text-xs transition-colors hover:bg-[var(--card2)]/60 relative ${
                        isChecked ? 'bg-[rgb(var(--acc)/0.12)]' : ''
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
                            className="w-4 h-4 rounded accent-[rgb(var(--acc))] cursor-pointer disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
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
                          <span
                            className={`zh-qi !w-8 !h-8 !rounded-[10px] ${
                              isDir
                                ? 'bg-[var(--yellow)] text-[#241a00]'
                                : isZip
                                ? 'bg-[var(--pink)] text-[#360c20]'
                                : isImage
                                ? 'bg-[var(--sky)] text-[#0b2438]'
                                : 'bg-[var(--card2)] text-[var(--text)]'
                            }`}
                          >
                            {isDir ? (
                              <Folder className="w-4 h-4" />
                            ) : isZip ? (
                              <FileArchive className="w-4 h-4" />
                            ) : isImage ? (
                              <ImageIcon className="w-4 h-4" />
                            ) : (
                              <FileCode2 className="w-4 h-4" />
                            )}
                          </span>
                          <span
                            className={`font-mono truncate ${
                              isDir || canEdit || isImage
                                ? 'font-bold text-[var(--text)]'
                                : 'text-[var(--dim)]'
                            }`}
                          >
                            {isRecursiveResult ? entry.path : entry.name}
                          </span>
                        </button>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        {entry.type === 'file' && (
                          <span className="text-[11px] font-mono tabular-nums text-[var(--dim)] hidden sm:inline">
                            {formatBytes(entry.size)}
                          </span>
                        )}
                        <span className="text-[11px] text-[var(--mute)] hidden md:inline w-24 text-right truncate">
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
                              className="zh-ib !w-8 !h-8 !rounded-[10px]"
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
                                className="zh-card w-48 py-1.5 z-50 text-xs font-bold"
                              >
                                {isImage && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void openImagePreview(entry.path)}
                                    className="w-full px-3 py-2 text-left text-[var(--text)] hover:bg-[var(--card2)] flex items-center gap-2 cursor-pointer"
                                  >
                                    <Eye className="w-3.5 h-3.5 text-[var(--blue)] shrink-0" />
                                    <span>Lihat Gambar</span>
                                  </button>
                                )}

                                {!isDir && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void handleDownloadFile(entry.path, entry.name)}
                                    className="w-full px-3 py-2 text-left text-[var(--text)] hover:bg-[var(--card2)] flex items-center gap-2 cursor-pointer"
                                  >
                                    <Download className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
                                    <span>Unduh File</span>
                                  </button>
                                )}

                                {canWrite && !isIgnored && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => void handleDuplicateEntry(entry.path)}
                                    className="w-full px-3 py-2 text-left text-[var(--text)] hover:bg-[var(--card2)] flex items-center gap-2 cursor-pointer"
                                  >
                                    <CopyPlus className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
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
                                    className="w-full px-3 py-2 text-left text-[var(--text)] hover:bg-[var(--card2)] flex items-center gap-2 cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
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
                                    className="w-full px-3 py-2 text-left text-[var(--text)] hover:bg-[var(--card2)] flex items-center gap-2 cursor-pointer"
                                  >
                                    <Move className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
                                    <span>Pindahkan</span>
                                  </button>
                                )}

                                {canWrite && isZip && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => handleExtractZip(entry.path)}
                                    className="w-full px-3 py-2 text-left text-[var(--text)] hover:bg-[var(--card2)] flex items-center gap-2 cursor-pointer"
                                  >
                                    <FileArchive className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
                                    <span>Ekstrak ZIP</span>
                                  </button>
                                )}

                                {canWrite && !isIgnored && !isZip && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => handleArchivePaths([entry.path])}
                                    className="w-full px-3 py-2 text-left text-[var(--text)] hover:bg-[var(--card2)] flex items-center gap-2 cursor-pointer"
                                  >
                                    <FileArchive className="w-3.5 h-3.5 text-[var(--dim)] shrink-0" />
                                    <span>Arsipkan (.zip)</span>
                                  </button>
                                )}

                                {canWrite && (
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => handleDeleteEntry(entry.path)}
                                    className="w-full px-3 py-2 text-left text-[var(--red)] hover:bg-[var(--card2)] flex items-center gap-2 cursor-pointer"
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
          <div className="zh-card-lg pointer-events-auto inline-flex flex-wrap items-center gap-2 px-3.5 py-2.5">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => {
                setMoveModalPaths(selectedPaths);
                setNewDestPath(currentDir);
              }}
              className="zh-btn xs"
            >
              <Move className="w-3.5 h-3.5 shrink-0" />
              <span>Move</span>
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => handleArchivePaths(selectedPaths)}
              className="zh-btn sec xs"
            >
              <FileArchive className="w-3.5 h-3.5 shrink-0" />
              <span>Archive</span>
            </button>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={handleBulkDelete}
              className="zh-btn red xs"
            >
              <Trash2 className="w-3.5 h-3.5 shrink-0" />
              <span>Delete</span>
            </button>
          </div>
        </div>
      )}

      {(previewImage || loadingPreview) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Preview gambar"
          onClick={(e) => {
            if (e.target === e.currentTarget && !loadingPreview) closeImagePreview();
          }}
        >
          <div className="zh-card-lg w-full max-w-3xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="px-4 py-3 border-b-[2.5px] border-[var(--ink)] bg-[var(--card2)] flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="zh-qi !w-8 !h-8 bg-[var(--sky)] text-[#0b2438]">
                  <ImageIcon className="w-4 h-4" />
                </span>
                <span className="text-xs font-mono font-bold text-[var(--text)] truncate">
                  {previewImage?.path || 'Memuat gambar...'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {previewImage && (
                  <button
                    type="button"
                    onClick={() => void handleDownloadFile(previewImage.path)}
                    className="zh-btn sec xs"
                  >
                    <Download className="w-3 h-3" />
                    <span>Unduh</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeImagePreview}
                  aria-label="Tutup preview gambar"
                  className="zh-ib !w-8 !h-8"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="p-4 flex-1 overflow-auto flex items-center justify-center bg-[#0b1024] min-h-[240px]">
              {loadingPreview || !previewImage ? (
                <div className="text-xs font-mono text-slate-300">Memuat gambar...</div>
              ) : (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img
                  src={previewImage.url}
                  alt={previewImage.path}
                  className="max-w-full max-h-[70vh] object-contain rounded-[14px] border-[2px] border-[var(--ink)]"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
