import * as AvatarPrimitive from '@radix-ui/react-avatar';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from './utils/cn.js';

const avatarVariants = cva(
  'inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full bg-brand-subtle font-medium text-brand-action ring-1 ring-brand/15 shadow-xs',
  {
    variants: {
      size: { sm: 'size-7 text-label', md: 'size-8 text-body', lg: 'size-10 text-section' },
    },
    defaultVariants: { size: 'md' },
  },
);

export interface AvatarProps extends VariantProps<typeof avatarVariants> {
  readonly src?: string;
  /** 用户 / 企业名称：图片缺失时取首字作占位，同时作为无障碍名称 */
  readonly name: string;
  readonly className?: string;
}

export function Avatar({ src, name, size, className }: AvatarProps) {
  const initial = Array.from(name.trim())[0] ?? '?';
  return (
    <AvatarPrimitive.Root role="img" aria-label={name} className={cn(avatarVariants({ size }), className)}>
      {src ? <AvatarPrimitive.Image src={src} alt="" className="size-full object-cover" /> : null}
      <AvatarPrimitive.Fallback aria-hidden="true">{initial}</AvatarPrimitive.Fallback>
    </AvatarPrimitive.Root>
  );
}
