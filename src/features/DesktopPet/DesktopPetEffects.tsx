import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const styles = stylex.create({
  layer: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' },
});

interface EffectsProps {
  heart?: number;
  reducedMotion: boolean;
  work?: 'channel' | 'mixed' | 'personal';
}

export const DesktopPetEffects = ({ heart, reducedMotion, work }: EffectsProps) => {
  if (!work && !heart) return null;
  return (
    <svg aria-hidden className={stylex.props(styles.layer).className} viewBox="0 0 100 100">
      {work && (
        <g data-pet-work={work} fill={cssVar.colorInfo}>
          {work !== 'personal' && (
            <g>
              <path
                d="M64 10h12a6 6 0 0 1 6 6v2a6 6 0 0 1-6 6h-7l-6 4v-4a7 7 0 0 1 1-14"
                fill={cssVar.colorInfoBg}
                stroke={cssVar.colorInfo}
              />
              {!reducedMotion && (
                <animateTransform
                  attributeName="transform"
                  dur="3s"
                  repeatCount="indefinite"
                  type="translate"
                  values="0 0;0 -2;0 0;0 0"
                />
              )}
            </g>
          )}
          {work !== 'personal' && (
            <g>
              <path
                d="M68 17h14a7 7 0 0 1 0 14v4l-6-4h-8a7 7 0 0 1 0-14"
                stroke={cssVar.colorBgElevated}
                strokeWidth="1.4"
              />
              {[0, 1, 2].map((index) => (
                <circle
                  cx={69 + index * 6}
                  cy={24}
                  fill={cssVar.colorBgElevated}
                  key={index}
                  r={1.8}
                >
                  {!reducedMotion && (
                    <animateTransform
                      attributeName="transform"
                      begin={`${index * 0.16}s`}
                      dur="2s"
                      repeatCount="indefinite"
                      type="translate"
                      values="0 0;0 -2;0 0;0 0;0 0;0 0;0 0"
                    />
                  )}
                </circle>
              ))}
            </g>
          )}
          {work !== 'channel' && (
            <g fill={cssVar.colorBgElevated} stroke={cssVar.colorInfo} strokeWidth="1.5">
              <rect height="17" rx="4" width="22" x="9" y="28" />
              {[0, 1, 2].map((index) => (
                <path
                  d={`M13 ${33 + index * 4}h${[12, 8, 14][index]}`}
                  key={index}
                  strokeLinecap="round"
                  strokeWidth="2"
                >
                  {!reducedMotion && (
                    <animate
                      attributeName="opacity"
                      begin={`${index * 0.5}s`}
                      dur="4s"
                      repeatCount="indefinite"
                      values="0.25;1;1;1;0.25"
                    />
                  )}
                </path>
              ))}
            </g>
          )}
        </g>
      )}
      {heart && (
        <g
          data-pet-heart={heart}
          fill={cssVar.colorError}
          stroke={cssVar.colorBgElevated}
          strokeWidth="1.3"
        >
          <path d="M36 31C12 18 29 6 36 15C43 6 60 18 36 31Z" />
          {!reducedMotion && (
            <>
              <animateTransform
                attributeName="transform"
                dur="1.8s"
                fill="freeze"
                type="translate"
                values="0 10;-2 0;2 -5;0 -10"
              />
              <animate attributeName="opacity" dur="1.8s" fill="freeze" values="0;1;1;0" />
            </>
          )}
        </g>
      )}
    </svg>
  );
};
