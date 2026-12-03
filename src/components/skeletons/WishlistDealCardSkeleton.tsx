import { EnhancedSkeleton } from '@/components/ui/enhanced-skeleton';

const WishlistDealCardSkeleton = () => (
  <div aria-hidden="true" className="grid min-w-0 grid-cols-[80px_minmax(0,1fr)] gap-3 rounded-2xl border border-gray-200 bg-white p-3 shadow-[0_8px_30px_rgb(0,0,0,0.06)] dark:border-gray-900 dark:bg-zinc-950 sm:flex sm:flex-col sm:gap-0 sm:p-6">
    <EnhancedSkeleton className="h-full min-h-28 w-full rounded-xl sm:h-40 sm:min-h-0" />
    <div className="flex min-w-0 flex-col sm:pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <EnhancedSkeleton shape="text" className="h-4 w-16" />
        <EnhancedSkeleton className="ms-auto h-[26px] w-24 rounded-full" />
      </div>
      <div className="mt-2 h-10 sm:h-14">
        <div className="flex h-5 items-center sm:h-7">
          <EnhancedSkeleton shape="text" className="h-3.5 w-full sm:h-4" />
        </div>
        <div className="flex h-5 items-center sm:h-7">
          <EnhancedSkeleton shape="text" className="h-3.5 w-4/5 sm:h-4" />
        </div>
      </div>
      <div className="mt-auto flex items-center gap-1 pt-2 sm:pt-3">
        <EnhancedSkeleton className="h-10 w-16 rounded-full" />
        <EnhancedSkeleton className="ml-auto h-10 w-10 shrink-0 rounded-md" />
        <EnhancedSkeleton shape="circle" className="h-10 w-10 shrink-0" />
      </div>
    </div>
    <div className="col-span-2 mt-auto grid grid-cols-2 gap-2 pt-3 sm:mt-3">
      <EnhancedSkeleton className="h-11 rounded-full" />
      <EnhancedSkeleton className="h-11 rounded-full" />
    </div>
  </div>
);

export default WishlistDealCardSkeleton;
