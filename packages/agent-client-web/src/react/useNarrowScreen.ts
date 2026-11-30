import { useEffect, useState } from 'react';

/** The phone layout's breakpoint: the width at which the kit's Dialog becomes a sheet. */
const PHONE = '(max-width: 760px)';

/** True while the window is as narrow as a phone; follows a resize or a rotation. Without `matchMedia` (a test document) it is false. */
export function useNarrowScreen(): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(PHONE).matches === true);
  useEffect(() => {
    const media = window.matchMedia?.(PHONE);
    if (!media) return;
    const update = () => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}
