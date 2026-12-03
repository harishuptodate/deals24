
import React from 'react';
import { EnhancedSkeleton } from '@/components/ui/enhanced-skeleton';

const DealCardSkeletonEnhanced = () => {
  return (
    <div className="animate-fade-up h-[392px]" aria-hidden="true">
      <div className="relative glass-effect rounded-2xl p-6 shadow-[0_8px_30px_rgb(0,0,0,0.06)] h-full flex flex-col border-gray-200 dark:border-gray-900 dark:bg-zinc-950">
        <div className="absolute top-3 right-3 flex items-center mt-2">
          <EnhancedSkeleton variant="shimmer" shape="circle" className="h-8 w-8" />
          <EnhancedSkeleton variant="shimmer" shape="circle" className="h-9 w-9" />
          <EnhancedSkeleton variant="shimmer" shape="circle" className="h-9 w-9" />
        </div>

        <div className="space-y-3 flex-1 flex flex-col min-h-0">
          <div className="space-y-2 flex-shrink-0">
            <div className="flex items-center">
              <EnhancedSkeleton variant="shimmer" className="h-[26px] w-28 max-w-full rounded-full" />
            </div>
            <div className="pr-20">
              <div className="flex h-[22.5px] items-center">
                <EnhancedSkeleton variant="shimmer" shape="text" className="h-4 w-full" />
              </div>
              <div className="flex h-[22.5px] items-center">
                <EnhancedSkeleton variant="shimmer" shape="text" className="h-4 w-4/5" />
              </div>
            </div>
          </div>
          <div className="flex-1 min-h-0 flex flex-col">
            <div className="mb-3 flex-shrink-0">
              <EnhancedSkeleton variant="shimmer" className="w-full h-40 rounded-lg" />
            </div>
          </div>
        </div>

        <div className="mt-auto pt-3 flex-shrink-0">
          <EnhancedSkeleton variant="shimmer" className="h-11 w-full rounded-full" />
        </div>
      </div>
    </div>
  );
};

export default DealCardSkeletonEnhanced;
