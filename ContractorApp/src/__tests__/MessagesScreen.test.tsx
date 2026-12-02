import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { PaperProvider } from 'react-native-paper';
import MessagesScreen from '../screens/MessagesScreen';
import { apiService } from '../services/api';
import { Message } from '../types';

/**
 * `WorkOrderDetailScreen` has always had a "Messages" button that calls
 * `navigation.navigate('Messages', { workOrderId })`, and both
 * `apiService.getMessages` / `sendMessage` and the backend routes already
 * existed — but no screen was registered under that name, so the button was a
 * dead end. These tests pin the screen that now backs that route.
 */
jest.mock('@react-navigation/native', () => ({
  useRoute: () => ({ params: { workOrderId: 'wo-1' } }),
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));

jest.mock('../services/api', () => ({
  apiService: {
    getMessages: jest.fn(),
    sendMessage: jest.fn(),
  },
}));

const mockedApi = apiService as jest.Mocked<typeof apiService>;

const existingMessage: Message = {
  id: 'm-1',
  content: 'The part is on order.',
  senderId: 'user-1',
  recipientId: 'user-2',
  maintenanceRequestId: 'wo-1',
  conversationId: 'conv-1',
  createdAt: '2026-01-02T10:30:00.000Z',
};

function renderScreen() {
  return render(
    <PaperProvider>
      <MessagesScreen />
    </PaperProvider>
  );
}

describe('MessagesScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('loads and renders the work order message thread', async () => {
    mockedApi.getMessages.mockResolvedValue({ data: [existingMessage] });

    renderScreen();

    await waitFor(() => {
      expect(mockedApi.getMessages).toHaveBeenCalledWith('wo-1');
    });
    expect(await screen.findByText('The part is on order.')).toBeTruthy();
  });

  it('shows an empty state when the thread has no messages', async () => {
    mockedApi.getMessages.mockResolvedValue({ data: [] });

    renderScreen();

    expect(await screen.findByText('No messages yet.')).toBeTruthy();
  });

  it('sends a trimmed message and appends it to the thread', async () => {
    mockedApi.getMessages.mockResolvedValue({ data: [] });
    const sent: Message = {
      ...existingMessage,
      id: 'm-2',
      content: 'On my way.',
    };
    mockedApi.sendMessage.mockResolvedValue({ data: sent });

    renderScreen();

    const input = await screen.findByLabelText('Message');
    fireEvent.changeText(input, '  On my way.  ');
    fireEvent.press(screen.getByLabelText('Send message'));

    await waitFor(() => {
      expect(mockedApi.sendMessage).toHaveBeenCalledWith('wo-1', 'On my way.');
    });
    expect(await screen.findByText('On my way.')).toBeTruthy();
  });

  it('does not call the API when the draft is blank', async () => {
    mockedApi.getMessages.mockResolvedValue({ data: [] });

    renderScreen();

    const input = await screen.findByLabelText('Message');
    fireEvent.changeText(input, '   ');
    fireEvent.press(screen.getByLabelText('Send message'));

    expect(mockedApi.sendMessage).not.toHaveBeenCalled();
  });
});
