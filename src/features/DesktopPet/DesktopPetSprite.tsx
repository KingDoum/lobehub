'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type SyntheticEvent, useEffect, useState } from 'react';

import {
  DESKTOP_PET_ANIMATIONS,
  DESKTOP_PET_DAILY_DELAY_MS,
  DESKTOP_PET_DAILY_MAX_DURATION_MS,
  type DesktopPetAnimationId,
  type DesktopPetDailyAnimationId,
  getDesktopPetDailyAnimation,
  getPrimaryDesktopPetAnimation,
} from './desktopPetAnimations';
import { DesktopPetEffects } from './DesktopPetEffects';
import type { DesktopPetMood } from './position';
import type { PetAction } from './useDesktopPetDisplayMood';

const styles = stylex.create({
  fallback: {
    position: 'absolute',
    insetBlock: 20,
    insetInline: 20,
    borderRadius: '50%',
    backgroundColor: cssVar.colorPrimaryBgHover,
    boxShadow: `inset 0 0 0 2px ${cssVar.colorPrimaryBorder}`,
  },
  media: {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    objectFit: 'cover',
  },
  root: {
    position: 'relative',
    display: 'block',
    overflow: 'hidden',
    width: '100%',
    height: '100%',
    borderRadius: '50%',
    userSelect: 'none',
  },
});

interface DesktopPetSpriteProps {
  agents?: number;
  mood: DesktopPetMood;
  onReactionEnd?: () => void;
  reaction?: { action: PetAction; sequence: number };
  reducedMotion?: boolean;
  summary?: { running: number; channelRunning?: number };
}

/**
 * Plays the licensed local WebM for the current mood. Idle time occasionally
 * yields to a short daily animation; attention and failure states never do.
 * Reduced-motion users and failed decoders get the matching transparent poster.
 */
export const DesktopPetSprite = memo<DesktopPetSpriteProps>(
  ({ agents = 0, mood, reducedMotion = false, reaction, onReactionEnd, summary }) => {
    const primaryAnimation = getPrimaryDesktopPetAnimation(mood);
    const [dailyAnimation, setDailyAnimation] = useState<DesktopPetDailyAnimationId | null>(null);
    const [failedVideos, setFailedVideos] = useState<DesktopPetAnimationId[]>([]);
    const [failedPoster, setFailedPoster] = useState<string | null>(null);
    const work =
      mood !== 'running'
        ? undefined
        : summary?.channelRunning
          ? summary.running
            ? 'mixed'
            : 'channel'
          : 'personal';
    const requested = reaction?.action === 'pat' ? undefined : reaction?.action;
    const isDaily = !requested && !reducedMotion && dailyAnimation !== null;
    const animation = requested ?? (isDaily ? dailyAnimation : primaryAnimation);
    const source = DESKTOP_PET_ANIMATIONS[animation];
    const videoFailed = failedVideos.includes(animation);
    const posterFailed = failedPoster === animation;
    const showPoster = reducedMotion || videoFailed;

    useEffect(() => {
      if (reducedMotion || requested || (mood !== 'idle' && !work) || dailyAnimation) return;
      if (work && failedVideos.includes('stretch')) return;

      const timer = window.setTimeout(
        () => {
          setDailyAnimation(
            work ? 'stretch' : getDesktopPetDailyAnimation(Math.random(), failedVideos),
          );
        },
        work ? 90_000 : DESKTOP_PET_DAILY_DELAY_MS,
      );

      return () => window.clearTimeout(timer);
    }, [dailyAnimation, failedVideos, mood, reducedMotion, requested, work]);

    if (
      dailyAnimation &&
      (requested ||
        reducedMotion ||
        (mood !== 'idle' && !work) ||
        (work && dailyAnimation !== 'stretch'))
    )
      setDailyAnimation(null);

    useEffect(() => {
      if (!isDaily) return;

      const timer = window.setTimeout(() => {
        setDailyAnimation(null);
      }, DESKTOP_PET_DAILY_MAX_DURATION_MS);

      return () => window.clearTimeout(timer);
    }, [dailyAnimation, isDaily]);

    const onVideoEnd = () => {
      if (requested) onReactionEnd?.();
      else if (isDaily) setDailyAnimation(null);
    };

    const onVideoError = (event: SyntheticEvent<HTMLVideoElement>) => {
      event.stopPropagation();
      setFailedVideos((failed) => (failed.includes(animation) ? failed : [...failed, animation]));
      if (requested) onReactionEnd?.();
      else if (isDaily) setDailyAnimation(null);
    };

    const onPosterError = (event: SyntheticEvent<HTMLImageElement>) => {
      event.stopPropagation();
      setFailedPoster(animation);
    };

    return (
      <span
        aria-hidden
        className={stylex.props(styles.root).className}
        data-pet-animation={animation}
        data-pet-mood={mood}
        data-pet-reduced-motion={reducedMotion ? 'true' : 'false'}
      >
        {showPoster ? (
          !posterFailed && (
            <img
              alt={''}
              className={stylex.props(styles.media).className}
              data-pet-media={'static'}
              draggable={false}
              src={source.poster}
              onError={onPosterError}
            />
          )
        ) : (
          <video
            autoPlay
            disablePictureInPicture
            muted
            playsInline
            className={stylex.props(styles.media).className}
            data-pet-media={'video'}
            key={requested ? `${animation}-${reaction?.sequence}` : animation}
            loop={!isDaily && !requested}
            preload={'auto'}
            src={source.video}
            ref={(video) => {
              if (video) video.playbackRate = animation === 'working' && agents > 1 ? 1.2 : 1;
            }}
            onEnded={onVideoEnd}
            onError={onVideoError}
          />
        )}
        {showPoster && posterFailed && (
          <span className={stylex.props(styles.fallback).className} data-pet-fallback={'true'} />
        )}
        <DesktopPetEffects
          heart={reaction?.action === 'pat' ? reaction.sequence : undefined}
          key={reaction?.action === 'pat' ? reaction.sequence : 0}
          reducedMotion={reducedMotion}
          work={work}
        />
      </span>
    );
  },
);

DesktopPetSprite.displayName = 'DesktopPetSprite';
