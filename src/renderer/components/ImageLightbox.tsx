import { ChevronLeft, ChevronRight, FolderOpen, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ImageGalleryEntry {
  src: string;
  title?: string;
  /** Absolute path, or a project-relative path when used together with projectId. */
  filePath?: string;
  projectId?: string;
}

export interface ImagePreviewState extends ImageGalleryEntry {
  gallery?: ImageGalleryEntry[];
  initialIndex?: number;
}

interface ImageLightboxProps {
  image: ImagePreviewState | null;
  onClose: () => void;
}

export function ImageLightbox({ image, onClose }: ImageLightboxProps) {
  const gallery = image?.gallery && image.gallery.length > 0 ? image.gallery : null;
  const [currentIndex, setCurrentIndex] = useState(0);

  useEffect(() => {
    setCurrentIndex(
      gallery
        ? Math.max(0, Math.min(gallery.length - 1, image?.initialIndex ?? 0))
        : 0,
    );
  }, [image, gallery]);

  const total = gallery ? gallery.length : 1;
  const activeEntry: ImageGalleryEntry | null = image
    ? gallery
      ? gallery[Math.max(0, Math.min(gallery.length - 1, currentIndex))] ?? image
      : image
    : null;

  useEffect(() => {
    if (!image) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      } else if (gallery && gallery.length > 1) {
        if (event.key === 'ArrowLeft') {
          setCurrentIndex((prev) => (prev - 1 + gallery.length) % gallery.length);
        } else if (event.key === 'ArrowRight') {
          setCurrentIndex((prev) => (prev + 1) % gallery.length);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [image, gallery, onClose]);

  if (!image || !activeEntry) return null;

  const canRevealFile = Boolean(activeEntry.filePath && window.cineforge?.openPathInShell);
  const displayTitle = activeEntry.title || image.title || '图片预览';

  return createPortal(
    <div
      className="modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={`图片预览：${displayTitle}`}
    >
      <div
        className="modal-panel"
        onClick={(event) => event.stopPropagation()}
        style={{
          maxWidth: 'min(96vw, 1440px)',
          maxHeight: '94vh',
          background: '#0b0d13',
          borderColor: 'rgba(255,255,255,.14)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            padding: '10px 12px',
            borderBottom: '1px solid rgba(255,255,255,.08)',
            minWidth: 0,
          }}
        >
          <strong
            style={{
              flex: 1,
              minWidth: 0,
              fontSize: 13,
              fontWeight: 650,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={displayTitle}
          >
            {total > 1 ? `${displayTitle} (${currentIndex + 1} / ${total})` : displayTitle}
          </strong>
          {total > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                title="上一张（←）"
                aria-label="上一张"
                onClick={() => setCurrentIndex((prev) => (prev - 1 + total) % total)}
              >
                <ChevronLeft size={14} />
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                title="下一张（→）"
                aria-label="下一张"
                onClick={() => setCurrentIndex((prev) => (prev + 1) % total)}
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
          {canRevealFile && (
            <button
              type="button"
              className="btn btn-sm"
              title="在系统文件管理器中显示该图片"
              onClick={() => {
                window.cineforge
                  .openPathInShell(activeEntry.filePath!, activeEntry.projectId)
                  .catch((err) => console.error('打开文件位置失败:', err));
              }}
            >
              <FolderOpen size={13} />
              打开文件位置
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            title="关闭预览（Esc）"
            onClick={onClose}
            aria-label="关闭图片预览"
          >
            <X size={14} />
          </button>
        </div>
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflow: 'auto',
            display: 'grid',
            placeItems: 'center',
            padding: 14,
            background:
              'radial-gradient(circle at center, rgba(255,255,255,.035), rgba(0,0,0,.28)), #05060a',
          }}
        >
          <img
            src={activeEntry.src}
            alt={displayTitle}
            style={{
              maxWidth: '100%',
              maxHeight: total > 1 ? 'calc(94vh - 140px)' : 'calc(94vh - 72px)',
              objectFit: 'contain',
              borderRadius: 8,
              boxShadow: '0 18px 50px rgba(0,0,0,.55)',
              display: 'block',
            }}
          />
        </div>
        {gallery && gallery.length > 1 && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              overflowX: 'auto',
              padding: '8px 12px',
              borderTop: '1px solid rgba(255,255,255,.08)',
              background: '#08090e',
            }}
          >
            {gallery.map((item, idx) => {
              const active = idx === currentIndex;
              return (
                <button
                  key={`${item.filePath ?? item.src}:${idx}`}
                  type="button"
                  onClick={() => setCurrentIndex(idx)}
                  title={item.title}
                  style={{
                    display: 'grid',
                    gap: 3,
                    padding: 3,
                    borderRadius: 6,
                    border: active
                      ? '1.5px solid #e5a93c'
                      : '1px solid rgba(255,255,255,0.12)',
                    background: active ? 'rgba(229,169,60,0.14)' : 'rgba(255,255,255,0.03)',
                    cursor: 'pointer',
                    flexShrink: 0,
                    maxWidth: 112,
                  }}
                >
                  <img
                    src={item.src}
                    alt={item.title || `关键帧 ${idx + 1}`}
                    style={{
                      width: 84,
                      height: 48,
                      objectFit: 'cover',
                      borderRadius: 4,
                      display: 'block',
                    }}
                  />
                  <span
                    style={{
                      fontSize: 10,
                      color: active ? '#fde68a' : '#9aa4ba',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {item.title || `#${idx + 1}`}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
