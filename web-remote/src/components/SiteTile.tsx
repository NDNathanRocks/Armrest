import { siteSign, siteTint } from "../utils/lockScreen";
import { Icon, type IconName } from "./Icon";

interface Props {
  /** A site or an app: its host name, or what it is called. Empty: only the icon. */
  site: string;
  letter: string;
  /** Drawn when there is no letter. */
  icon: IconName;
  iconSize?: number;
  /** Size, corners and text size. */
  className: string;
}

/**
 * A letter on the site's own colour, so sites are told apart at a glance: the same tile in the
 * playing card, the TV's tabs and the row of apps. Drawn here rather than fetching each site's
 * picture: that would tell a third party which sites are open. The letter is drawn by CSS: as text
 * it would become part of the button's name for voice control ("YYouTube").
 */
export function SiteTile({ site, letter, icon, iconSize = 16, className }: Props) {
  const tint = siteTint(site);
  const sign = letter ? siteSign(site) : null;
  return (
    <span
      aria-hidden
      data-letter={(!sign && letter) || undefined}
      className={`flex flex-none items-center justify-center font-bold uppercase ${className} ${letter ? "text-[#fff] before:content-[attr(data-letter)]" : "bg-key-2"}`}
      style={letter ? { background: `radial-gradient(120% 120% at 50% 0%, ${tint}, color-mix(in oklab, ${tint} 22%, #0d1512) 82%)`, textShadow: "0 1px 3px rgb(0 0 0 / 0.5)" } : undefined}
    >
      {sign && <Icon name={sign} size={iconSize} />}
      {!letter && <Icon name={icon} size={iconSize} />}
    </span>
  );
}
