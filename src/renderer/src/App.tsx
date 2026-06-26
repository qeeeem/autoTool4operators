import { HashRouter } from 'react-router-dom'
import { AppRouter } from './router'

export default function App(): JSX.Element {
  return (
    <HashRouter>
      <AppRouter />
    </HashRouter>
  )
}
