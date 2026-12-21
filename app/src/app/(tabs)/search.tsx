import type { ReactElement } from 'react';
import { IdeasView } from '../../ideas/components/IdeasView';

// The iOS system search tab (iOS 26.1 and later; Android and older iOS have no such trigger). It hosts
// the same query input and the same list as the Ideas tab.
export default function Search(): ReactElement {
  return <IdeasView variant="search" />;
}
