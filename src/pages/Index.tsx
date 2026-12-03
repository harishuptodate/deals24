
import React, { lazy, Suspense } from 'react';
import Navbar from '../components/Navbar';
import { Spotlight } from '@/components/ui/Spootlight';
import ErrorBoundary from '../components/ErrorBoundary';
import { Skeleton } from "@/components/ui/skeleton";
import DealCardSkeletonEnhanced from '../components/skeletons/DealCardSkeletonEnhanced';
import DealGridHeader from '../components/grid/DealGridHeader';
import { BigFooter } from '../components/BigFooter';

// Lazy-loaded components
const HeroSection = lazy(() => import('../components/HeroSection'));
const DealGrid = lazy(() => import('../components/DealGrid'));
const StayUpdated = lazy(() => import('../components/StayUpdated'));

// Loading fallbacks
const HeroSectionFallback = () => (
  <section aria-hidden="true" className="relative py-7 md:py-10 min-[1025px]:py-7 overflow-hidden bg-gradient-to-b from-apple-lightGray to-white dark:from-[#09090B] dark:to-[#09090B] flex items-center justify-center flex-col">
    <div className="container px-4 max-w-4xl text-center space-y-3 md:space-y-4 min-[1025px]:space-y-6">
      <Skeleton className="inline-block rounded-full p-px text-[0.7rem] min-[1025px]:text-sm font-medium leading-[1.05rem] min-[1025px]:leading-6">
        <span className="invisible block py-[0.175rem] min-[1025px]:py-1 px-3.5 min-[1025px]:px-5">✨ Welcome to Deals24</span>
      </Skeleton>
      <div className="text-[1.05rem] md:text-[1.3rem] min-[1025px]:text-4xl font-bold tracking-tight leading-tight">
        <div className="text-sm md:text-[1.05rem] min-[1025px]:text-3xl mb-[0.175rem] min-[1025px]:mb-1">
          <Skeleton className="mx-auto w-fit"><span className="invisible">Your one-stop destination for</span></Skeleton>
        </div>
        <Skeleton className="inline-block px-2 py-2 rounded-sm"><span className="invisible">deals, discounts, and offers</span></Skeleton>
      </div>
    </div>
  </section>
);

const DealGridFallback = () => (
  <section className="py-3 bg-gradient-to-t from-apple-lightGray to-white dark:from-[#121212] dark:to-[#09090B]">
    <div className="container mx-auto px-4">
      <DealGridHeader />
      <div aria-hidden="true" className="mb-5 min-[1025px]:mb-6 overflow-hidden pb-1.5 min-[1025px]:pb-2">
        <div className="flex w-max items-center gap-1.5 min-[1025px]:gap-2">
          <Skeleton className="size-[13px] min-[1025px]:size-4 mr-[0.2rem] min-[1025px]:mr-1" />
          {['All', 'Best Deals', 'Electronics & Home', 'Laptops & PCs', 'Gadgets & Tech', 'Lifestyle & Accessories', 'Mobile Phones', 'Fashion', 'Miscellaneous'].map((label) => (
            <Skeleton key={label} className="px-2.5 min-[1025px]:px-3 py-[0.3rem] min-[1025px]:py-1.5 rounded-full text-[0.7rem] min-[1025px]:text-sm font-medium">
              <span className="invisible">{label}</span>
            </Skeleton>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[...Array(8)].map((_, i) => (
          <DealCardSkeletonEnhanced key={i} />
        ))}
      </div>
    </div>
  </section>
);

const StayUpdatedFallback = () => (
  <section className="relative py-16 overflow-hidden dark:bg-[#0a0a0a]">
    <div aria-hidden="true" className="container mx-auto px-4 text-center relative z-10">
      <div className="rounded-3xl p-12 shadow-lg">
        <Skeleton className="mx-auto mb-4 w-fit text-2xl font-semibold"><span className="invisible">Stay Updated</span></Skeleton>
        <Skeleton className="mx-auto mb-8 w-fit">
          <span className="invisible">Join our Telegram channel to get instant notifications about the best deals.</span>
        </Skeleton>
        <Skeleton className="inline-flex h-11 items-center px-8 text-sm font-medium rounded-full">
          <span className="invisible">Join Telegram Channel</span>
        </Skeleton>
      </div>
    </div>
    <BigFooter />
  </section>
);

const Index = () => {
	return (
		<div className="min-h-screen bg-gradient-to-b from-apple-lightGray to-white dark:from-[#09090B] dark:to-[#09090B]">
			{/* Spotlight behind */}
			<div className="dark:block hidden">
				<Spotlight
					className="absolute left-1/4 top-0 -translate-x-1/2 scale-125 md:left-60 md:top-[-5rem] md:scale-100 max-w-full overflow-hidden md:max-w-none"
					fill="gray"
				/>
			</div>
			<ErrorBoundary>
				<Navbar />
			</ErrorBoundary>
			<main>
				<ErrorBoundary>
					<Suspense fallback={<HeroSectionFallback />}>
						<HeroSection />
					</Suspense>
				</ErrorBoundary>
				<ErrorBoundary>
					<Suspense fallback={<DealGridFallback />}>
						<DealGrid />
					</Suspense>
				</ErrorBoundary>
				<ErrorBoundary>
					<Suspense fallback={<StayUpdatedFallback />}>
						<StayUpdated />
					</Suspense>
				</ErrorBoundary>
			</main>
		</div>
	);
};

export default Index;
