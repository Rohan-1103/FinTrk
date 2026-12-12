import {fireEvent,render,screen} from '@testing-library/react'
import {MemoryRouter} from 'react-router-dom'
import {beforeEach,expect,test,vi} from 'vitest'
const fixture=vi.hoisted(()=>({state:{ready:true,updateAvailable:false,installAvailable:false,installed:false,error:''},activate:vi.fn(),install:vi.fn(),check:vi.fn()}))
vi.mock('./pwa',()=>({usePwa:()=>fixture.state,activatePwaUpdate:fixture.activate,installPwa:fixture.install,checkPwaUpdate:fixture.check}))
import {PwaSettings,PwaUpdateNotice} from './PwaControls'
beforeEach(()=>{fixture.state={ready:true,updateAvailable:false,installAvailable:false,installed:false,error:''};fixture.activate.mockClear();fixture.install.mockClear();fixture.check.mockClear()})
test('app update never activates before draft acknowledgement and cancel preserves the current page',()=>{
 fixture.state.updateAvailable=true;render(<PwaUpdateNotice/>)
 fireEvent.click(screen.getByRole('button',{name:'Review app update'}))
 expect(screen.getByRole('button',{name:'Reload and update'})).toBeDisabled()
 fireEvent.click(screen.getByRole('button',{name:'Later'}));expect(fixture.activate).not.toHaveBeenCalled()
 fireEvent.click(screen.getByRole('button',{name:'Review app update'}));fireEvent.click(screen.getByRole('checkbox'))
 fireEvent.click(screen.getByRole('button',{name:'Reload and update'}));expect(fixture.activate).toHaveBeenCalledOnce()
})
test('installation offers browser instructions until a supported install prompt is available',()=>{
 const view=render(<MemoryRouter><PwaSettings/></MemoryRouter>)
 expect(screen.getByRole('region',{name:'Install FinTrk'})).toHaveTextContent('Android Chrome')
 expect(screen.queryByRole('button',{name:'Install app'})).not.toBeInTheDocument()
 fixture.state.installAvailable=true;view.rerender(<MemoryRouter><PwaSettings/></MemoryRouter>)
 fireEvent.click(screen.getByRole('button',{name:'Install app'}));expect(fixture.install).toHaveBeenCalledOnce()
 fireEvent.click(screen.getByRole('button',{name:'Check for app update'}));expect(fixture.check).toHaveBeenCalledOnce()
})
